import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LogOut } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { Brand } from '../components/brand.tsx'
import { LanguageSwitch } from '../components/language-switch.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx'
import { Input, Label } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError, auth, fetchMe } from '../lib/api.ts'
import { meQuery, STAGE_PATH, stageOf } from '../lib/session.ts'
import { useSignOut } from '../lib/sign-out.ts'

/** The message key for a failed request: the API's code picks it; anything unknown is generic. */
function errorKey(e: unknown, byCode: Record<string, string>, fallback = 'common.error'): string {
  if (e instanceof ApiError) return byCode[e.code] ?? byCode[`status:${e.status}`] ?? fallback
  if (e instanceof TypeError) return 'common.network' // fetch could not reach the server
  return fallback
}

/** After any step: reload the session and go where it now belongs. */
function useContinue() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return async () => {
    const me = await queryClient.fetchQuery({ ...meQuery, queryFn: fetchMe, staleTime: 0 })
    await navigate({ to: STAGE_PATH[stageOf(me)], replace: true })
  }
}

function AuthFrame({ title, description, signedIn = false, children }: { title: string; description?: string; signedIn?: boolean; children: ReactNode }) {
  const t = useT()
  const signOut = useSignOut()
  return (
    <div className="flex min-h-screen flex-col bg-secondary">
      <header className="flex items-center justify-between gap-3 px-5 py-4 md:px-8">
        <Brand />
        <div className="flex items-center gap-2">
          <LanguageSwitch />
          {signedIn ? (
            <Button variant="ghost" size="sm" onClick={() => void signOut()}>
              <LogOut aria-hidden />
              {t('nav.signOut')}
            </Button>
          ) : null}
        </div>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pt-8 pb-16 md:pt-16">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{title}</CardTitle>
            {description ? <CardDescription>{description}</CardDescription> : null}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </main>
    </div>
  )
}

function Field({ id, label, hint, ...input }: { id: string; label: string; hint?: string } & ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

const submit = (run: () => void) => (e: FormEvent) => {
  e.preventDefault()
  run()
}

export function SignInScreen() {
  const t = useT()
  const navigate = useNavigate()
  const next = useContinue()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const signIn = useMutation({
    mutationFn: () => auth.signIn(username.trim(), password),
    onSuccess: async (r) => {
      setPassword('')
      if (r?.twoFactorRedirect) await navigate({ to: '/sign-in/verify' })
      else await next()
    },
  })
  return (
    <AuthFrame title={t('signIn.title')}>
      <form className="grid gap-4" onSubmit={submit(() => signIn.mutate())}>
        {signIn.isError ? <Alert>{t(errorKey(signIn.error, { 'status:401': 'signIn.failed' }))}</Alert> : null}
        <Field id="username" label={t('signIn.username')} hint={t('signIn.usernameHint')} autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field id="password" label={t('signIn.password')} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" disabled={signIn.isPending}>
          {signIn.isPending ? t('common.loading') : t('signIn.submit')}
        </Button>
      </form>
    </AuthFrame>
  )
}

export function VerifyScreen() {
  const t = useT()
  const next = useContinue()
  const [backup, setBackup] = useState(false)
  const [code, setCode] = useState('')
  const verify = useMutation({
    mutationFn: () => (backup ? auth.verifyBackupCode(code.trim()) : auth.verifyTotp(code.replace(/\s/g, ''))),
    onSuccess: () => next(),
    onError: () => setCode(''),
  })
  return (
    <AuthFrame title={t('totp.title')} description={backup ? t('totp.backupIntro') : t('totp.intro')}>
      <form className="grid gap-4" onSubmit={submit(() => verify.mutate())}>
        {verify.isError ? <Alert>{t(errorKey(verify.error, {}, 'totp.failed'))}</Alert> : null}
        {backup ? (
          <Field id="code" label={t('totp.backupCode')} autoComplete="off" autoCapitalize="none" spellCheck={false} required value={code} onChange={(e) => setCode(e.target.value)} />
        ) : (
          <Field id="code" label={t('totp.code')} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required value={code} onChange={(e) => setCode(e.target.value)} />
        )}
        <Button type="submit" disabled={verify.isPending}>
          {verify.isPending ? t('common.loading') : t('totp.submit')}
        </Button>
        <Button
          type="button"
          variant="link"
          onClick={() => {
            setBackup((b) => !b)
            setCode('')
            verify.reset()
          }}
        >
          {backup ? t('totp.useApp') : t('totp.useBackup')}
        </Button>
      </form>
    </AuthFrame>
  )
}

/** The secret inside an otpauth:// URI, for people who cannot scan. */
export function totpSecret(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}

export function EnrolScreen() {
  const t = useT()
  const next = useContinue()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [qr, setQr] = useState<string | null>(null)
  const [codesSaved, setCodesSaved] = useState(false)
  // gcTime 0: the TOTP secret and backup codes leave the mutation cache as soon as this screen goes (security review, 1.8A).
  const enable = useMutation({ mutationFn: () => auth.enableMfa(password), onSuccess: () => setPassword(''), gcTime: 0 })
  const confirm = useMutation({ mutationFn: () => auth.verifyTotp(code.replace(/\s/g, '')), onError: () => setCode(''), gcTime: 0 })
  const uri = enable.data?.totpURI

  useEffect(() => {
    if (!uri) return
    let live = true
    QRCode.toDataURL(uri, { margin: 1, width: 192 }).then((url) => live && setQr(url), () => live && setQr(null))
    return () => {
      live = false
    }
  }, [uri])

  if (confirm.isSuccess && enable.data) {
    return (
      <AuthFrame signedIn title={t('enrol.backupTitle')} description={t('enrol.backupIntro')}>
        <div className="grid gap-4">
          <ul className="grid grid-cols-2 gap-2 rounded-md bg-secondary p-3 font-mono text-sm">
            {enable.data.backupCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={codesSaved} onChange={(e) => setCodesSaved(e.target.checked)} />
            {t('enrol.done')}
          </label>
          <Button
            disabled={!codesSaved}
            onClick={() => {
              setQr(null)
              enable.reset()
              confirm.reset()
              void next()
            }}
          >
            {t('common.continue')}
          </Button>
        </div>
      </AuthFrame>
    )
  }

  if (!uri) {
    return (
      <AuthFrame signedIn title={t('enrol.title')} description={t('enrol.intro')}>
        <form className="grid gap-4" onSubmit={submit(() => enable.mutate())}>
          {enable.isError ? <Alert>{t(errorKey(enable.error, { INVALID_PASSWORD: 'enrol.wrongPassword' }))}</Alert> : null}
          <Field id="password" label={t('enrol.password')} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button type="submit" disabled={enable.isPending}>
            {enable.isPending ? t('common.loading') : t('enrol.start')}
          </Button>
        </form>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame signedIn title={t('enrol.title')} description={t('enrol.scan')}>
      <form className="grid gap-4" onSubmit={submit(() => confirm.mutate())}>
        <div className="flex justify-center">{qr ? <img src={qr} alt={t('enrol.qrAlt')} width={192} height={192} /> : null}</div>
        <div className="grid gap-1">
          <p className="text-xs text-muted-foreground">{t('enrol.keyLabel')}</p>
          <code className="rounded-md bg-secondary px-2 py-1.5 font-mono text-sm break-all select-all">{totpSecret(uri)}</code>
        </div>
        {confirm.isError ? <Alert>{t(errorKey(confirm.error, {}, 'enrol.failed'))}</Alert> : null}
        <Field id="code" label={t('enrol.code')} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required value={code} onChange={(e) => setCode(e.target.value)} />
        <Button type="submit" disabled={confirm.isPending}>
          {confirm.isPending ? t('common.loading') : t('enrol.confirm')}
        </Button>
      </form>
    </AuthFrame>
  )
}

export const MIN_PASSWORD = 10

export function ChangePasswordScreen() {
  const t = useT()
  const next = useContinue()
  const [current, setCurrent] = useState('')
  const [fresh, setFresh] = useState('')
  const [again, setAgain] = useState('')
  const [local, setLocal] = useState<string | null>(null)
  const change = useMutation({
    mutationFn: () => auth.changePassword(current, fresh),
    onSuccess: async () => {
      setCurrent('')
      setFresh('')
      setAgain('')
      await next()
    },
  })
  const onSubmit = () => {
    change.reset()
    if (fresh.length < MIN_PASSWORD) return setLocal('changePassword.tooShort')
    if (fresh !== again) return setLocal('changePassword.mismatch')
    if (fresh === current) return setLocal('changePassword.unchanged')
    setLocal(null)
    change.mutate()
  }
  const message =
    local ??
    (change.isError
      ? errorKey(change.error, {
          INVALID_PASSWORD: 'changePassword.wrongPassword',
          PASSWORD_UNCHANGED: 'changePassword.unchanged',
          PASSWORD_TOO_SHORT: 'changePassword.tooShort',
          PASSWORD_COMPROMISED: 'changePassword.weak',
        })
      : null)
  return (
    <AuthFrame signedIn title={t('changePassword.title')} description={t('changePassword.intro')}>
      <form className="grid gap-4" onSubmit={submit(onSubmit)}>
        {message ? <Alert>{t(message)}</Alert> : null}
        <Field id="current" label={t('changePassword.current')} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field id="new" label={t('changePassword.next')} hint={t('changePassword.rules')} type="password" autoComplete="new-password" required value={fresh} onChange={(e) => setFresh(e.target.value)} />
        <Field id="again" label={t('changePassword.confirm')} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        <Button type="submit" disabled={change.isPending}>
          {change.isPending ? t('common.loading') : t('changePassword.submit')}
        </Button>
      </form>
    </AuthFrame>
  )
}
