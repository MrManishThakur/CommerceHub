process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CORS_ORIGINS = 'http://localhost:3000';
// Defaults to the Docker Compose database. Unit tests never connect.
process.env.MONGODB_URI =
  process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0';
process.env.RATE_LIMIT_PER_MINUTE = '100000'; // its own test uses a lower limit
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters';
process.env.SMTP_URL = 'smtp://127.0.0.1:1025';
process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
process.env.RAZORPAY_KEY_SECRET = 'test-key-secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-secret';
