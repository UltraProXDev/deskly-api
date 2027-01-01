const http = require('http');
const PORT = process.env.PORT || 4510;

const API_KEY = 'demo-key';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STARTED_AT = Date.now();

function isoDate(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + (days || 0));
  return d.toISOString().slice(0, 10);
}

const desks = [
  { id: 'desk-1', label: 'North 01', zone: 'north', monitor: true, standing: false },
  { id: 'desk-2', label: 'North 02', zone: 'north', monitor: true, standing: true },
  { id: 'desk-3', label: 'South 01', zone: 'south', monitor: false, standing: false },
  { id: 'desk-4', label: 'South 02', zone: 'south', monitor: true, standing: false },
  { id: 'desk-5', label: 'Quiet 01', zone: 'quiet', monitor: true, standing: true },
  { id: 'desk-6', label: 'Quiet 02', zone: 'quiet', monitor: false, standing: false },
];

// In-memory state (resets when the mock restarts), mirroring the real server.
let bookings = [
  {
    id: 'bkg_seed01',
    deskId: 'desk-1',
    date: isoDate(1),
    bookedBy: 'priya@example.com',
    createdAt: new Date().toISOString(),
  },
];

function newBookingId() {
  return 'bkg_' + Math.random().toString(16).slice(2, 8).padEnd(6, '0');
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function checkApiKey(req, res) {
  const supplied = req.headers['x-api-key'];
  if (!supplied) {
    send(res, 401, {
      error: 'MISSING_API_KEY',
      message: 'Provide your key in the X-API-Key header.',
    });
    return false;
  }
  if (supplied !== API_KEY) {
    send(res, 403, {
      error: 'INVALID_API_KEY',
      message: 'The supplied X-API-Key is not valid.',
    });
    return false;
  }
  return true;
}

function validateBooking(body) {
  const payload = body && typeof body === 'object' ? body : {};
  const missing = ['deskId', 'date'].filter((f) => !payload[f]);
  if (missing.length > 0) {
    return {
      status: 400,
      error: 'VALIDATION_ERROR',
      message: 'Both deskId and date are required to create a booking.',
      details: missing.map((field) => ({ field, issue: 'required' })),
    };
  }
  if (typeof payload.date !== 'string' || !DATE_PATTERN.test(payload.date)) {
    return {
      status: 400,
      error: 'VALIDATION_ERROR',
      message: 'date must be formatted as YYYY-MM-DD.',
      details: [{ field: 'date', issue: 'format' }],
    };
  }
  if (payload.date < isoDate(0)) {
    return {
      status: 400,
      error: 'VALIDATION_ERROR',
      message: 'date must not be in the past.',
      details: [{ field: 'date', issue: 'past' }],
    };
  }
  if (!desks.find((d) => d.id === payload.deskId)) {
    return {
      status: 404,
      error: 'DESK_NOT_FOUND',
      message: 'No desk exists with id ' + payload.deskId + '.',
    };
  }
  const conflict = bookings.find(
    (b) => b.deskId === payload.deskId && b.date === payload.date
  );
  if (conflict) {
    return {
      status: 409,
      error: 'DESK_UNAVAILABLE',
      message: 'Desk ' + payload.deskId + ' is already booked on ' + payload.date + '.',
      conflictingBookingId: conflict.id,
    };
  }
  return null;
}

function readJsonBody(req, cb) {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    if (!raw) return cb({});
    try {
      cb(JSON.parse(raw));
    } catch (e) {
      cb({});
    }
  });
}

const server = http.createServer((req, res) => {
  const method = req.method;
  const parsed = new URL(req.url, 'http://localhost');
  const path = parsed.pathname.replace(/\/+$/, '') || '/';
  const query = parsed.searchParams;

  // @endpoint GET /health
  if (method === 'GET' && path === '/health') {
    return send(res, 200, {
      status: 'ok',
      service: 'deskly',
      version: '1.0.0',
      mode: 'mock',
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  }

  const isDesks = path === '/desks';
  const deskMatch = path.match(/^\/desks\/([^/]+)$/);
  const isBookings = path === '/bookings';
  const bookingMatch = path.match(/^\/bookings\/([^/]+)$/);

  const known =
    (isDesks && method === 'GET') ||
    (deskMatch && method === 'GET') ||
    (isBookings && (method === 'GET' || method === 'POST')) ||
    (bookingMatch && (method === 'GET' || method === 'DELETE'));

  if (!known) {
    return send(res, 404, {
      error: 'NOT_FOUND',
      message: 'Mock route not defined: ' + method + ' ' + path,
    });
  }

  if (!checkApiKey(req, res)) return;

  // @endpoint GET /desks
  if (isDesks && method === 'GET') {
    const zone = query.get('zone');
    const wanted = zone ? String(zone).toLowerCase() : null;
    return send(res, 200, wanted ? desks.filter((d) => d.zone === wanted) : desks);
  }

  // @endpoint GET /desks/:id
  if (deskMatch && method === 'GET') {
    const id = decodeURIComponent(deskMatch[1]);
    const desk = desks.find((d) => d.id === id);
    if (!desk) {
      return send(res, 404, {
        error: 'DESK_NOT_FOUND',
        message: 'No desk exists with id ' + id + '.',
      });
    }
    return send(res, 200, desk);
  }

  // @endpoint GET /bookings
  if (isBookings && method === 'GET') {
    const date = query.get('date');
    const deskId = query.get('deskId');
    const results = bookings.filter(
      (b) => (!date || b.date === date) && (!deskId || b.deskId === deskId)
    );
    return send(res, 200, { count: results.length, bookings: results });
  }

  // @endpoint POST /bookings
  if (isBookings && method === 'POST') {
    return readJsonBody(req, (body) => {
      const problem = validateBooking(body);
      if (problem) {
        const { status, ...rest } = problem;
        return send(res, status, rest);
      }
      const booking = {
        id: newBookingId(),
        deskId: body.deskId,
        date: body.date,
        bookedBy: body.bookedBy || 'unassigned',
        createdAt: new Date().toISOString(),
      };
      bookings.push(booking);
      return send(res, 201, booking);
    });
  }

  // @endpoint GET /bookings/:id
  if (bookingMatch && method === 'GET') {
    const id = decodeURIComponent(bookingMatch[1]);
    const booking = bookings.find((b) => b.id === id);
    if (!booking) {
      return send(res, 404, {
        error: 'BOOKING_NOT_FOUND',
        message: 'No booking exists with id ' + id + '.',
      });
    }
    return send(res, 200, booking);
  }

  // @endpoint DELETE /bookings/:id
  if (bookingMatch && method === 'DELETE') {
    const id = decodeURIComponent(bookingMatch[1]);
    const index = bookings.findIndex((b) => b.id === id);
    if (index === -1) {
      return send(res, 404, {
        error: 'BOOKING_NOT_FOUND',
        message: 'No booking exists with id ' + id + '.',
      });
    }
    bookings.splice(index, 1);
    return send(res, 200, { released: true, bookingId: id });
  }

  return send(res, 404, {
    error: 'NOT_FOUND',
    message: 'Mock route not defined: ' + method + ' ' + path,
  });
});

server.listen(PORT);
