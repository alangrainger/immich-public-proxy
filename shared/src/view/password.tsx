import { KeyType } from '../types'
import { jsonForInlineScript } from '../utils/text'

interface PasswordProps {
  shareKey: string
  /** Whether `shareKey` is a share key or a slug: the unlock checks the password with Immich. */
  keyType: KeyType
  notifyInvalidPassword: boolean
  /** Path prefix the app is mounted under, without a trailing slash. Empty at the root. */
  basePath?: string
}

const submitScript = (unlockUrl: string) => `
  function showMessage (text) {
    const message = document.getElementById('unlock-message')
    message.textContent = text
    message.hidden = false
  }

  async function submitForm (formElement) {
    const formData = new FormData(formElement)
    try {
      const res = await fetch(${jsonForInlineScript(unlockUrl)}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(formData.entries()))
      })
      if (res.status === 200) {
        window.location.reload()
      } else if (res.status === 401) {
        showMessage('Invalid password')
        formElement.elements.password.select()
      } else if (res.status === 429) {
        const minutes = Math.max(1, Math.ceil(Number(res.headers.get('Retry-After')) / 60)) || 10
        showMessage('Too many wrong passwords. Try again in ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.'))
      }
    } catch (e) { }
  }

  document.getElementById('unlock')
    .addEventListener('submit', function (e) {
      e.preventDefault()
      submitForm(this)
    })
`

export function Password ({ shareKey, keyType, notifyInvalidPassword, basePath = '' }: PasswordProps) {
  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0"/>
        <title>Password required</title>
        <link rel="icon" href={basePath + '/share/static/favicon.ico'} type="image/x-icon"/>
        <link type="text/css" rel="stylesheet" href={basePath + '/share/static/pico.min.css'}/>
      </head>
      <body>
        <header></header>
        <main class="container">
          <div class="grid">
            <div></div>
            <div>
              <form id="unlock" method="post">
                <input
                  type="password"
                  name="password"
                  placeholder="Password"
                  aria-label="Password"
                  required
                  autoFocus
                />
                <small id="unlock-message" hidden={!notifyInvalidPassword}>{notifyInvalidPassword ? 'Invalid password' : ''}</small>
                <input type="hidden" name="key" value={shareKey}/>
                <input type="hidden" name="keyType" value={keyType}/>
                <button type="submit">
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"
                       stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                       class="lucide lucide-lock-open">
                    <rect width="18" height="11" x="3" y="11" rx="2" ry="2"/>
                    <path d="M7 11V7a5 5 0 0 1 9.9-1"/>
                  </svg>
                  Unlock
                </button>
              </form>
            </div>
            <div></div>
          </div>
        </main>
        <script dangerouslySetInnerHTML={{ __html: submitScript(basePath + '/share/unlock') }}/>
      </body>
    </html>
  )
}
