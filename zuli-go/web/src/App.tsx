import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader, Notification, Title, Badge, Switch } from '@mantine/core'
import { api, subscribeSSE, type State } from './api'
import PlugList from './PlugList'
import PlugDetail from './PlugDetail'
import Groups from './Groups'

export default function App() {
  const [state, setState] = useState<State | null>(null)
  const [selKey, setSelKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let alive = true
    api
      .getState()
      .then((s) => alive && setState(s))
      .catch((e: Error) => setNotice(e.message))
    const unsub = subscribeSSE((s) => alive && setState(s))
    return () => {
      alive = false
      unsub()
    }
  }, [])

  // Keep a sensible selection: connected plug, else first in list.
  useEffect(() => {
    if (!state) return
    const keys = state.plugs.map((p) => p.key)
    if (selKey && keys.includes(selKey)) return
    const connected = state.plugs.find((p) => p.connected)
    setSelKey(connected?.key ?? keys[0] ?? null)
  }, [state, selKey])

  const flash = useCallback((msg: string | null) => {
    setNotice(msg)
    window.clearTimeout(noticeTimer.current)
    if (msg) noticeTimer.current = window.setTimeout(() => setNotice(null), 5000)
  }, [])

  // run: invoke an action, surface errors, let SSE refresh the UI.
  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true)
      try {
        await fn()
        flash(null)
      } catch (e) {
        flash((e as Error).message)
      } finally {
        setBusy(false)
      }
    },
    [flash],
  )

  const snap = state?.snapshot
  const selected = state?.plugs.find((p) => p.key === selKey) ?? null

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <Title order={1} className="!text-xl">
          Zuli
        </Title>
        <div className="flex items-center gap-3">
          {snap?.scanning && (
            <Badge variant="light" color="gray">
              scanning…
            </Badge>
          )}
          {snap?.connected && (
            <Badge variant="light" color="grape">
              connected
            </Badge>
          )}
          {busy && <Loader size="xs" />}
          <Switch
            size="md"
            label="auto"
            checked={state?.auto ?? false}
            disabled={state === null}
            onChange={(e) => void run(() => api.setAuto(e.currentTarget.checked))}
          />
        </div>
      </header>

      {state?.auto_note && (
        <div className="-mt-2 text-xs text-zinc-500">{state.auto_note}</div>
      )}

      {notice && (
        <Notification color="red" onClose={() => flash(null)} withCloseButton>
          {notice}
        </Notification>
      )}

      {state === null ? (
        <div className="flex justify-center py-16">
          <Loader />
        </div>
      ) : (
        <>
          {selected && (
            <PlugDetail plug={selected} snap={snap} busy={busy} run={run} />
          )}
          <Groups groups={state.groups ?? []} plugs={state.plugs} busy={busy} run={run} />
          <PlugList
            plugs={state.plugs}
            selKey={selKey}
            onSelect={setSelKey}
            busy={busy}
            run={run}
          />
        </>
      )}
    </div>
  )
}