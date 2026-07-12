/* auth.js — Login page logic */
(function () {
  'use strict';

  // Redirect if already logged in
  const token = localStorage.getItem('safenet_token');
  const role  = localStorage.getItem('safenet_role');
  if (token && role === 'admin') {
    window.location.replace('/dashboard.html');
    return;
  }

  const form      = document.getElementById('loginForm');
  const btnText   = document.querySelector('.btn-text');
  const btnSpinner = document.querySelector('.btn-spinner');
  const errorEl   = document.getElementById('loginError');

  function setLoading(state) {
    if (state) {
      btnText.classList.add('hidden');
      btnSpinner.classList.remove('hidden');
      form.querySelector('button').disabled = true;
    } else {
      btnText.classList.remove('hidden');
      btnSpinner.classList.add('hidden');
      form.querySelector('button').disabled = false;
    }
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.classList.remove('hidden');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.classList.add('hidden');

    const email    = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;

    if (!email || !password) { showError('Please enter both email and password.'); return; }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        showError(data.error || 'Login failed. Please check your credentials.');
        return;
      }

      if (data.user.role !== 'admin') {
        showError('Access denied. This portal is for admin and police only.');
        return;
      }

      // Store credentials
      localStorage.setItem('safenet_token', data.token);
      localStorage.setItem('safenet_user',  JSON.stringify(data.user));
      localStorage.setItem('safenet_role',  data.user.role);

      window.location.replace('/dashboard.html');
    } catch (err) {
      showError('Network error. Please make sure the server is running.');
    } finally {
      setLoading(false);
    }
  });
})();
