(() => {
  const loginPanel = document.querySelector('#login-panel');
  const dashboard = document.querySelector('#dashboard');
  const loginForm = document.querySelector('#login-form');
  const loginMessage = document.querySelector('#login-message');
  const rowsElement = document.querySelector('#enquiry-rows');
  const tableMessage = document.querySelector('#table-message');

  function showDashboard(isSignedIn) {
    loginPanel.classList.toggle('is-hidden', isSignedIn);
    dashboard.classList.toggle('is-hidden', !isSignedIn);
    if (!isSignedIn) document.querySelector('#password').value = '';
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }

  function addCell(row, value, className = '') {
    const cell = document.createElement('td');
    cell.textContent = value || '—';
    if (className) cell.className = className;
    row.append(cell);
    return cell;
  }

  function renderRows(entries) {
    rowsElement.replaceChildren();
    for (const entry of entries) {
      const row = document.createElement('tr');
      addCell(row, formatDate(entry.receivedAt));
      addCell(row, entry.fullName);
      addCell(row, entry.email);
      addCell(row, entry.phone);
      addCell(row, entry.subject);
      addCell(row, entry.message);
      const actionCell = document.createElement('td');
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'delete-button';
      removeButton.textContent = 'Delete';
      removeButton.setAttribute('aria-label', `Delete enquiry from ${entry.fullName || 'visitor'}`);
      removeButton.addEventListener('click', () => deleteEnquiry(entry.id));
      actionCell.append(removeButton);
      row.append(actionCell);
      rowsElement.append(row);
    }
  }

  async function deleteEnquiry(id) {
    if (!window.confirm('Remove this enquiry from the Excel file? This cannot be undone.')) return;
    try {
      const response = await fetch(`/api/admin/enquiries/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Accept: 'application/json' } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Could not remove this enquiry.');
      await loadEnquiries();
    } catch (error) {
      tableMessage.textContent = error.message;
      tableMessage.classList.remove('is-hidden');
    }
  }

  async function loadEnquiries() {
    tableMessage.classList.add('is-hidden');
    rowsElement.replaceChildren();
    try {
      const response = await fetch('/api/admin/enquiries');
      if (response.status === 401) { showDashboard(false); return; }
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not load enquiries.');
      renderRows(result.rows || []);
      document.querySelector('#total-count').textContent = result.total ?? 0;
      document.querySelector('#shown-count').textContent = `Showing ${result.rows?.length || 0} most recent (maximum 500)`;
      if (!result.rows?.length) {
        tableMessage.textContent = 'No enquiries yet. New contact form submissions will appear here.';
        tableMessage.classList.remove('is-hidden');
      }
    } catch (error) {
      tableMessage.textContent = error.message;
      tableMessage.classList.remove('is-hidden');
    }
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginMessage.textContent = '';
    const submit = loginForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    submit.querySelector('span').textContent = 'Signing in…';
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(loginForm).entries())),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Sign in failed.');
      showDashboard(true);
      await loadEnquiries();
    } catch (error) {
      loginMessage.textContent = error instanceof TypeError ? 'Could not reach the admin service.' : error.message;
    } finally {
      submit.disabled = false;
      submit.querySelector('span').textContent = 'Sign in';
    }
  });

  document.querySelector('#refresh-button').addEventListener('click', loadEnquiries);
  document.querySelector('#logout-button').addEventListener('click', async () => {
    await fetch('/api/admin/logout', { method: 'POST' });
    showDashboard(false);
  });

  fetch('/api/admin/session').then((response) => {
    if (response.ok) { showDashboard(true); loadEnquiries(); }
    else showDashboard(false);
  }).catch(() => showDashboard(false));
})();
