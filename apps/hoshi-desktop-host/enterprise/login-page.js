/** Standalone gateway sign-in page for the Web surface; Desktop uses the native welcome window. */

/**
 * Render the enterprise login page.
 * @param title - product title.
 * @returns a self-contained HTML page with no external resources.
 */
export function loginPage(title) {
  const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escaped}</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f7f9;color:#15171a;display:grid;place-items:center;min-height:100vh;margin:0}main{background:#fff;padding:32px;border-radius:16px;box-shadow:0 12px 40px #0002;width:min(420px,90vw)}h1{font-size:20px;margin:0 0 8px}p{color:#5b6472;margin:0 0 24px}label{display:block;font-size:13px;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #ccd2da;border-radius:8px;font-size:15px}button{margin-top:20px;width:100%;padding:11px;border:0;border-radius:8px;background:#1769e0;color:#fff;font-size:15px;cursor:pointer}#error{color:#b42318;min-height:20px;margin-top:12px}</style></head>
<body><main><h1>Enterprise sign in</h1><p>Sign in with your enterprise account to open ${escaped}.</p><form id="form"><label for="username">Username</label><input id="username" name="username" autocomplete="username" required><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required><button type="submit">Sign in</button></form><div id="error"></div></main>
<script>
document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const error = document.getElementById('error')
  error.textContent = ''
  const body = { username: document.getElementById('username').value, password: document.getElementById('password').value }
  try {
    const response = await fetch('/hoshi/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: location.origin }, body: JSON.stringify(body) })
    const result = await response.json()
    if (response.ok && result.ok) { location.href = '/'; return }
    error.textContent = result.message || 'Sign-in failed. Please try again.'
  } catch { error.textContent = 'Enterprise gateway is unavailable. Please try again.' }
})
</script></body></html>`
}
