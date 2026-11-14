// The flat page: a password gate in front of the app. The server's session cookie (HttpOnly, 180 days)
// unlocks the agent and voice APIs; the app itself only loads once it is there.

const form = document.getElementById('login') as HTMLFormElement;
const passwordInput = document.getElementById('password') as HTMLInputElement;
const errorEl = document.getElementById('login-error')!;
const submit = form.querySelector('button')!;

async function hasSession(): Promise<boolean> {
  try {
    return (await fetch('/api/session')).ok;
  } catch {
    return false;
  }
}

function loginMessage(status: number): string {
  if (status === 401) return 'Wrong password';
  if (status === 429) return 'Too many attempts. Try again in an hour.';
  return 'Could not log in. Try again later.';
}

function waitForLogin(): Promise<void> {
  form.hidden = false;
  passwordInput.focus();
  return new Promise((resolve) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      errorEl.textContent = '';
      try {
        const response = await fetch('/api/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password: passwordInput.value }),
        });
        if (response.ok) {
          form.hidden = true;
          resolve();
          return;
        }
        errorEl.textContent = loginMessage(response.status);
      } catch {
        errorEl.textContent = loginMessage(0);
      }
      submit.disabled = false;
      passwordInput.select();
    });
  });
}

// Dev only: an emulated headset for scripted screenshots (viewer/shots). The check keeps it out of production builds.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('shots')) (await import('./dev/shots')).install();
else if (!(await hasSession())) await waitForLogin();
await import('./app');
export {};
