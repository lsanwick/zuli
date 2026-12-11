import { useEffect, useState } from 'react'
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Modal,
  Slider,
  Tabs,
  Text,
  TextInput,
} from '@mantine/core'
import { api, timeAgo, type DeviceSchedule, type Plug, type Snapshot } from './api'
import DesiredEditor from './DesiredEditor'

interface Props {
  plug: Plug
  snap?: Snapshot
  busy: boolean
  run: (fn: () => Promise<unknown>) => Promise<void>
}

function actionLabel(a: number): string {
  return a === 1 ? 'on' : a === 2 ? 'off' : '?'
}

// weekdaysBitmaskToNames renders the Sunday-first bitmask as day labels.
function dayLabels(bits: number): string {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const out: string[] = []
  for (let i = 0; i < 7; i++) if (bits & (1 << i)) out.push(names[i])
  return out.join(' ')
}

export default function PlugDetail({ plug, snap, busy, run }: Props) {
  const connected = snap?.connected && snap.key === plug.key
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(plug.name)
  const [tab, setTab] = useState<string | null>('desired')
  const [devSchedules, setDevSchedules] = useState<DeviceSchedule[] | null>(null)
  const [loadingDev, setLoadingDev] = useState(false)

  useEffect(() => {
    setDevSchedules(null)
  }, [plug.key])

  // Prefer a fresh manual read; fall back to the snapshot the server keeps
  // live (auto mode reads schedules on connect).
  const schedules = devSchedules ?? snap?.schedules ?? null

  const saveName = () =>
    void run(async () => {
      await api.rename(plug.key, name)
      setRenaming(false)
    })

  const loadDevSchedules = () => {
    setLoadingDev(true)
    void run(async () => {
      const r = await api.deviceSchedules(plug.key)
      setDevSchedules(r.schedules)
    }).finally(() => setLoadingDev(false))
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-lg font-semibold">{plug.name}</h2>
            {connected ? <Badge color="grape">connected</Badge> : <Badge color="gray">idle</Badge>}
          </div>
          <div className="text-xs text-zinc-500">
            seen {timeAgo(plug.last_seen)}
            {snap?.version && ` · v${snap.version}`}
            {snap?.serial && ` · ${snap.serial}`}
          </div>
        </div>
        <ActionIcon variant="subtle" onClick={() => { setName(plug.name); setRenaming(true) }}>
          ✎
        </ActionIcon>
        {connected && (
          <ActionIcon variant="subtle" color="red" disabled={busy} onClick={() => void run(() => api.disconnect(plug.key))}>
            ⏻
          </ActionIcon>
        )}
      </div>

      {snap?.last_error && (
        <div className="rounded border border-red-900 bg-red-950/50 p-2 text-xs text-red-300">
          {snap.last_error}
        </div>
      )}

      {!connected ? (
        <Group>
          <Button
            color="grape"
            disabled={busy || snap?.connected === true}
            onClick={() => void run(() => api.connect(plug.key))}
          >
            connect
          </Button>
          {snap?.connected && (
            <Text size="sm" c="dimmed">
              {snap.name} is connected — disconnect it first.
            </Text>
          )}
        </Group>
      ) : (
        <>
          <Group grow>
            <Button
              size="md"
              color="grape"
              variant={snap.on ? 'filled' : 'light'}
              disabled={busy}
              onClick={() => void run(() => api.on(plug.key, snap.brightness))}
            >
              {snap.on ? 'on' : 'turn on'}
            </Button>
            <Button
              size="md"
              variant={snap.on ? 'light' : 'filled'}
              color="gray"
              disabled={busy}
              onClick={() => void run(() => api.off(plug.key))}
            >
              off
            </Button>
          </Group>

          <div>
            <Text size="xs" c="dimmed">
              brightness {snap.brightness}%
            </Text>
            <Slider
              value={snap.brightness}
              min={0}
              max={100}
              disabled={busy || !snap.on}
              onChange={(v) => void run(() => api.on(plug.key, v))}
            />
          </div>

          <Group>
            <Button size="xs" variant="light" disabled={busy} onClick={() => void run(() => api.refresh(plug.key))}>
              refresh
            </Button>
            {snap.power && (
              <Badge variant="light" color="gray">
                {(snap.power.power_mw / 1000).toFixed(1)} W · {(snap.power.current_ma / 1000).toFixed(2)} A · pf{' '}
                {(snap.power.pf_milli / 1000).toFixed(2)}
              </Badge>
            )}
          </Group>
        </>
      )}

      {connected && (
        <Tabs value={tab} onChange={setTab}>
          <Tabs.List>
            <Tabs.Tab value="desired">desired state</Tabs.Tab>
            <Tabs.Tab value="device">on the plug</Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="desired" pt="sm">
            <DesiredEditor plugKey={plug.key} busy={busy} run={run} />
          </Tabs.Panel>

          <Tabs.Panel value="device" pt="sm">
            {schedules === null ? (
              <Button size="xs" variant="light" disabled={busy || loadingDev} onClick={loadDevSchedules}>
                read schedules from plug
              </Button>
            ) : schedules.length === 0 ? (
              <Text size="sm" c="dimmed">
                no schedules stored on the plug
              </Text>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {schedules.map((s, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <Badge color={s.action === 1 ? 'teal' : 'gray'} variant="light">
                      {s.enabled ? actionLabel(s.action) : `${actionLabel(s.action)} (off)`}
                    </Badge>
                    <span>
                      {String(s.hour).padStart(2, '0')}:{String(s.minute).padStart(2, '0')}
                    </span>
                    <span className="text-xs text-zinc-500">{dayLabels(s.weekdays)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Tabs.Panel>
        </Tabs>
      )}

      <Modal opened={renaming} onClose={() => setRenaming(false)} title="rename plug" size="sm">
        <Group>
          <TextInput
            className="flex-1"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Enter' && saveName()}
            maxLength={60}
            autoFocus
          />
          <Button disabled={busy || name.trim() === ''} onClick={saveName}>
            save
          </Button>
        </Group>
      </Modal>
    </section>
  )
}