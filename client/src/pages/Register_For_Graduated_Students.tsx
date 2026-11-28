

import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { useDemoAuth } from '../auth/useDemoAuth'

export default function Register_For_Graduated_Students() {
  const { verifyRegistration } = useDemoAuth()
  const navigate = useNavigate()
  const [step, setStep] = useState<'details' | 'code'>('details')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [document, setDocument] = useState<File | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setSubmitting(true)

    try {
      if (step === 'details') {
        if (!document) {
          setError('Upload a diploma or degree document.')
          return
        }
        await api.authGraduateRegister({ name, email, password, document })
        setStep('code')
        return
      }

      const result = await verifyRegistration(email, code)
      if (!result.ok) {
        setError(result.error)
        return
      }
      navigate('/profile')
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : 'Registration failed. Please try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="page page--auth">
      <header className="page__header page__header--auth">
        <h1>{step === 'details' ? 'Graduate student registration' : 'Verify your email'}</h1>
        <p className="muted">
          {step === 'details'
            ? 'Create an account and upload your diploma or degree.'
            : `Enter the 6-digit code sent to ${email}.`}
        </p>
      </header>

      <div className="auth-card">
        <form className="auth-form" onSubmit={handleSubmit}>
          {step === 'details' ? (
            <>
              <label className="auth-form__field">
                Name
                <input
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Alex Chen"
                  autoComplete="name"
                  required
                />
              </label>

              <label className="auth-form__field">
                Email
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@example.com"
                  autoComplete="email"
                  required
                />
              </label>

              <label className="auth-form__field">
                Diploma / Degree document
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                  onChange={(event) => setDocument(event.target.files?.[0] ?? null)}
                  required
                />
                <span className="muted">PDF, PNG, JPG, or WEBP; up to 8 MB.</span>
              </label>

              <label className="auth-form__field">
                Password
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 4 characters"
                  autoComplete="new-password"
                  minLength={4}
                  required
                />
              </label>
            </>
          ) : (
            <label className="auth-form__field">
              Verification code
              <input
                type="text"
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="6-digit code"
                required
              />
            </label>
          )}

          {error && <p className="auth-form__error" role="alert">{error}</p>}

          <button type="submit" className="auth-form__submit" disabled={submitting}>
            {submitting
              ? 'Please wait…'
              : step === 'details'
                ? 'Send verification code'
                : 'Verify and create account'}
          </button>
        </form>
      </div>

      <p className="auth-back">
        <Link to="/login">Back to log in</Link>
        <br />
        <Link to="/">Back to home</Link>
      </p>
    </main>
  )
}
