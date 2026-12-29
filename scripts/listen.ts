import { io } from 'socket.io-client';

/** Prints live events. Usage: set ACCESS_TOKEN, then `npm run listen`. */
const url = process.env.API_ORIGIN ?? 'http://localhost:5000';
const token = process.env.ACCESS_TOKEN;
if (!token) throw new Error('Set ACCESS_TOKEN to the access token from a login');

const socket = io(url, { auth: { token } });
socket.on('connect', () => console.log(`Connected to ${url}. Press Ctrl+C to stop.`));
socket.on('connect_error', (err) => console.log('Not connected:', err.message));
socket.onAny((event, data) => console.log(new Date().toLocaleTimeString(), event, data));
socket.on('disconnect', (reason) => {
  // When the server closes the connection on purpose, the client does not reconnect.
  const ended = reason === 'io server disconnect';
  console.log(ended ? 'Closed by the server: log in again for a new token' : `Lost: ${reason}`);
});
