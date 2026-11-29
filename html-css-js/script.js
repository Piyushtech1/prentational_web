(() => {
  const pages = [...document.querySelectorAll('.page')];
  const navLinks = [...document.querySelectorAll('.main-nav [data-page]')];
  const mainNav = document.querySelector('.main-nav');
  const menuToggle = document.querySelector('.menu-toggle');
  const themeToggle = document.querySelector('.theme-toggle');

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('northline-theme', theme);
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    themeToggle.setAttribute('aria-label', `Switch to ${nextTheme} mode`);
    themeToggle.title = `Switch to ${nextTheme} mode`;
    themeToggle.querySelector('span').textContent = theme === 'dark' ? '☼' : '☾';
  }

  const savedTheme = localStorage.getItem('northline-theme');
  applyTheme(savedTheme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  themeToggle.addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

  function showPage() {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const target = hash ? document.getElementById(hash) : null;
    const page = target?.closest('.page') || pages.find((item) => item.id === hash) || pages[0];
    pages.forEach((item) => item.classList.toggle('active', item === page));
    navLinks.forEach((link) => {
      const active = link.dataset.page === page.id;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.title = `${page.dataset.title} — Northline`;
    mainNav.classList.remove('open');
    menuToggle.setAttribute('aria-expanded', 'false');
    if (target && target !== page) requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  window.addEventListener('hashchange', showPage);
  showPage();
  menuToggle.addEventListener('click', () => {
    const open = mainNav.classList.toggle('open');
    menuToggle.setAttribute('aria-expanded', String(open));
  });
  document.querySelector('#copyright-year').textContent = new Date().getFullYear();

  const form = document.querySelector('#contact-form');
  if (!form) return;
  const fields = [...form.querySelectorAll('input, textarea')];
  const messageField = form.elements.namedItem('message');
  const characterCount = form.querySelector('.current-count');
  const status = form.querySelector('.form-status');
  const submitButton = form.querySelector('button[type="submit"]');
  const buttonLabel = submitButton.querySelector('.button-label');
  const updateCharacterCount = () => { if (characterCount) characterCount.textContent = String(messageField.value.length); };
  updateCharacterCount();

  function setStatus(message = '', kind = '') {
    status.textContent = message;
    status.className = `form-status ${kind}`;
  }

  function validate(field) {
    const value = field.value.trim();
    const error = field.parentElement.querySelector('.field-error');
    let message = '';
    if (field.required && !value) message = 'This field is required.';
    else if (field.name === 'fullName' && value.length < 2) message = 'Please enter your full name.';
    else if (field.name === 'email' && !/^[^\s@]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(value)) message = 'Enter a valid email address.';
    else if (field.name === 'phone' && value && (!/^\+?[\d\s().-]+$/.test(value) || value.replace(/\D/g, '').length < 7 || value.replace(/\D/g, '').length > 15 || !/[1-9]/.test(value))) message = 'Enter a valid phone number with 7 to 15 digits.';
    else if (field.name === 'subject' && value.length < 2) message = 'Please add a subject.';
    else if (field.name === 'message' && value.length < 10) message = 'Please write at least 10 characters.';
    else if (field.name === 'message' && value.length > 2000) message = 'Keep your message under 2000 characters.';
    field.setAttribute('aria-invalid', String(Boolean(message)));
    error.textContent = message;
    return !message;
  }

  fields.forEach((field) => {
    field.addEventListener('blur', () => validate(field));
    field.addEventListener('input', () => {
      if (field.hasAttribute('aria-invalid')) validate(field);
      if (field.name === 'message') updateCharacterCount();
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setStatus();
    if (!fields.map(validate).every(Boolean)) {
      setStatus('Please check the highlighted fields and try again.', 'error');
      form.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.setAttribute('aria-busy', 'true');
    buttonLabel.textContent = 'Sending your note…';
    setStatus('Sending your message…');
    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form).entries())),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'We couldn’t send your message right now. Please try again shortly.');
      form.reset();
      updateCharacterCount();
      fields.forEach((field) => field.removeAttribute('aria-invalid'));
      form.querySelectorAll('.field-error').forEach((error) => { error.textContent = ''; });
      setStatus(result.message || 'Thanks for reaching out. Your message has been sent, and our team will be in touch.', 'success');
    } catch (error) {
      const message = error instanceof TypeError ? 'We couldn’t reach our server. Please check your connection and try again.' : error.message;
      setStatus(message, 'error');
    } finally {
      submitButton.disabled = false;
      submitButton.removeAttribute('aria-busy');
      buttonLabel.textContent = 'Send your message';
    }
  });
})();
