import { useEffect, useState } from 'react'
import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Loader,
  NumberInput,
  SegmentedControl,
  Switch,
  Text,
} from '@mantine/core'
import { api, DAY_NAMES, type DesiredState, type Schedule, type SyncReport } from './api'

interface Props {
  plugKey: string
  busy: boolean
  run: (fn: () => Promise<unknown>) => Promise<void>
  /** Server-computed: stored desired state differs from what is on the plug. */
  diverged: boolean
}

function defaultSchedule(): Schedule {
  return {
    action: 'off',
    hour: 8,
    minute: 0,
    second: 0,
    weekdays: [true, true, true, true, true, true, true],
    enabled: true,
  }
}

function hhmm(s: { hour: number; minute: number }): string {
  return `${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`
}

export default function DesiredEditor({ plugKey, busy, run, diverged }: Props) {
  const [desired, setDesired] = useState<DesiredState | null>(null)
  const [saved, setSaved] = useState<DesiredState | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [report, setReport] = useState<SyncReport | null>(null)

  useEffect(() => {
    setLoaded(false)
    void run(async () => {
      const r = await api.getDesired(plugKey)
      setDesired(r.state)
      setSaved(r.state)
      setLoaded(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugKey])

  if (!loaded || !desired || !saved) {
    return (
      <div className="flex justify-center py-6">
        <Loader size="sm" />
      </div>
    )
  }

  const dirty = JSON.stringify(desired) !== JSON.stringify(saved)
  const canSave = !busy && (dirty || diverged)

  const update = (patch: Partial<DesiredState>) =>
    setDesired({ ...desired, ...patch })

  const updateSchedule = (i: number, patch: Partial<Schedule>) => {
    const schedules = desired.schedules.map((s, j) => (j === i ? { ...s, ...patch } : s))
    update({ schedules })
  }

  // One button: persist the draft, then push it to the plug.
  const saveAndSync = () =>
    void run(async () => {
      const r = await api.putDesired(plugKey, desired)
      setSaved(r.state)
      setDesired(r.state)
      const st = await api.sync(plugKey)
      setReport(st.sync ?? null)
    })

  return (
    <div className="flex flex-col gap-4">
      <Text size="sm" c="dimmed">
        The plug forgets schedules on power loss, so this is the source of
        truth. Save &amp; sync pushes it to the plug.
      </Text>

      <div
        className={`rounded-lg border p-2 text-sm ${
          dirty || diverged
            ? 'border-amber-900 bg-amber-950/40 text-amber-200'
            : 'border-zinc-800 bg-zinc-900/40 text-zinc-400'
        }`}
      >
        {dirty
          ? 'Unsaved changes — save & sync to push them to the plug.'
          : diverged
            ? 'The plug differs from the saved config — save & sync to repair it.'
            : 'In sync with the plug.'}
      </div>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
          Schedules ({desired.schedules.length})
        </h3>
        {desired.schedules.map((s, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-lg border border-zinc-800 p-3">
            <Group gap="sm" wrap="wrap">
              <SegmentedControl
                size="xs"
                value={s.action}
                onChange={(v) => updateSchedule(i, { action: v as Schedule['action'] })}
                data={[
                  { label: 'on', value: 'on' },
                  { label: 'off', value: 'off' },
                ]}
              />
              <input
                type="time"
                className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm"
                value={hhmm(s)}
                onChange={(e) => {
                  const [h, m] = e.target.value.split(':').map(Number)
                  if (!Number.isNaN(h) && !Number.isNaN(m)) {
                    updateSchedule(i, { hour: h, minute: m })
                  }
                }}
              />
              <Switch
                size="sm"
                label="enabled"
                checked={s.enabled}
                onChange={(e) => updateSchedule(i, { enabled: e.currentTarget.checked })}
              />
              <ActionIcon
                variant="subtle"
                color="red"
                ml="auto"
                onClick={() =>
                  update({ schedules: desired.schedules.filter((_, j) => j !== i) })
                }
              >
                ✕
              </ActionIcon>
            </Group>
            <Group gap={4} wrap="wrap">
              {s.weekdays.map((on, d) => (
                <Checkbox
                  key={d}
                  size="xs"
                  label={DAY_NAMES[d]}
                  checked={on}
                  onChange={(e) => {
                    const weekdays = s.weekdays.map((v, j) => (j === d ? e.currentTarget.checked : v))
                    updateSchedule(i, { weekdays })
                  }}
                />
              ))}
            </Group>
          </div>
        ))}
        <Button
          size="xs"
          variant="light"
          w="fit"
          onClick={() => update({ schedules: [...desired.schedules, defaultSchedule()] })}
        >
          + add schedule
        </Button>
      </section>

      <section className="flex flex-col gap-2 rounded-lg border border-zinc-800 p-3">
        <Group gap="md" wrap="wrap">
          <div className="w-40">
            <Text size="xs" c="dimmed">
              configured brightness
            </Text>
            <NumberInput
              size="sm"
              value={desired.brightness}
              min={0}
              max={100}
              onChange={(v) => update({ brightness: typeof v === 'number' ? v : 0 })}
            />
          </div>
          <Switch
            size="sm"
            label="sync clock on save & sync"
            checked={desired.clock_sync}
            onChange={(e) => update({ clock_sync: e.currentTarget.checked })}
          />
        </Group>
      </section>

      <Button onClick={saveAndSync} disabled={!canSave} color="grape">
        save &amp; sync
      </Button>

      {report && (
        <div className="rounded-lg border border-zinc-800 p-3 text-sm">
          <Text size="sm" fw={600}>
            last sync
          </Text>
          <Text size="sm" c="dimmed">
            {report.schedules_added?.length ?? 0} schedule(s) added,{' '}
            {report.schedules_removed?.length ?? 0} removed
            {report.clock_set ? ', clock set' : ''}
            {report.brightness_set >= 0 ? `, brightness → ${report.brightness_set}` : ''}
            {!report.schedules_added?.length && !report.schedules_removed?.length && !report.clock_set && report.brightness_set < 0
              ? 'already in sync — nothing changed'
              : ''}
          </Text>
        </div>
      )}
    </div>
  )
}