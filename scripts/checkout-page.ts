import { createServer } from 'node:http';

/** A minimal page for trying Razorpay test payments, because this project has no frontend. */
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>CommerceHub test payment</title>
<style>
  body { font: 16px system-ui; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; }
  label { display: block; margin: 1rem 0; }
  input { width: 100%; box-sizing: border-box; padding: .5rem; font: inherit; }
  button { padding: .6rem 1.2rem; font: inherit; }
  pre { white-space: pre-wrap; background: #f3f3f3; color: #111; padding: 1rem; }
</style>
</head>
<body>
<h1>Test payment</h1>
<form id="form">
  <label>API address <input id="api" value="http://localhost:5000/api/v1" required></label>
  <label>Customer access token <input id="token" type="password" autocomplete="off" required></label>
  <label>Order ID <input id="order" autocomplete="off" required></label>
  <button>Pay</button>
</form>
<pre id="output">Test mode only. No real money moves.</pre>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
  const byId = (id) => document.getElementById(id);
  const show = (value) => {
    byId('output').textContent =
      typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  };

  async function post(path, body) {
    const url = byId('api').value + '/orders/' + encodeURIComponent(byId('order').value.trim());
    const response = await fetch(url + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + byId('token').value.trim(),
      },
      body: JSON.stringify(body || {}),
    });
    const result = await response.json();
    if (!result.success) throw new Error(result.message);
    return result.data;
  }

  byId('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const { payment, keyId, orderNumber } = await post('/payment');
      const checkout = new Razorpay({
        key: keyId,
        order_id: payment.razorpayOrderId,
        name: 'CommerceHub',
        description: orderNumber,
        handler: (result) => post('/payment/verify', {
          razorpay_payment_id: result.razorpay_payment_id,
          razorpay_order_id: result.razorpay_order_id,
          razorpay_signature: result.razorpay_signature,
        }).then(show, (error) => show(error.message)),
      });
      checkout.on('payment.failed', ({ error }) => show('Failed: ' + error.description));
      checkout.open();
    } catch (error) {
      show(error.message);
    }
  });
</script>
</body>
</html>`;

// Port 3000 matches the default CORS_ORIGINS.
createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8').end(html);
}).listen(3000, '127.0.0.1', () => console.log('Open http://localhost:3000'));
