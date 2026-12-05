// Password page: POST the password to the unlock URL (from the form's
// data-unlock-url), which checks it with Immich, and reload on success.
// External rather than inline so the Content-Security-Policy can stay
// `script-src 'self'`.
(function () {
  var form = document.getElementById('unlock')
  if (!form) return
  var message = document.getElementById('unlock-message')
  var button = form.querySelector('button[type="submit"]')

  function show (text) {
    if (!message) return
    message.textContent = text
    message.hidden = !text
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault()
    var data = Object.fromEntries(new FormData(form).entries())
    if (button) button.disabled = true
    show('')
    try {
      var res = await fetch(form.dataset.unlockUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      })
      if (res.status === 200) {
        window.location.reload()
        return
      } else if (res.status === 401) {
        show('Invalid password')
      } else if (res.status === 429) {
        var retry = Number(res.headers.get('Retry-After')) || 0
        show('Too many attempts. Try again in ' + Math.max(1, Math.ceil(retry / 60)) + ' minute(s).')
      } else if (res.status === 404) {
        show('This share is no longer available.')
      } else {
        show('Could not check the password. Try again later.')
      }
    } catch (err) {
      show('Could not check the password. Try again later.')
    }
    if (button) button.disabled = false
  })
})()
