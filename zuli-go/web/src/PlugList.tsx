import { ActionIcon, Badge, Button, Tooltip } from '@mantine/core'
import { api, timeAgo, type Plug } from './api'

interface Props {
  plugs: Plug[]
  selKey: string | null
  onSelect: (key: string) => void
  busy: boolean
  run: (fn: () => Promise<unknown>) => Promise<void>
}

export default function PlugList({ plugs, selKey, onSelect, busy, run }: Props) {
  if (plugs.length === 0) {
    return (
      <section className="rounded-lg border border-zinc-800 p-6 text-center text-zinc-500">
        No plugs seen yet. The server is scanning — a plug appears here the
        first time it advertises. (Plugs only advertise while disconnected.)
      </section>
    )
  }
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
        Plugs
      </h2>
      {plugs.map((p) => {
        const sel = p.key === selKey
        return (
          <div
            key={p.key}
            onClick={() => onSelect(p.key)}
            className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors ${
              sel ? 'border-grape-700 bg-zinc-800/60' : 'border-zinc-800 hover:border-zinc-600'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{p.name}</span>
                {p.connected && <Badge color="grape">on</Badge>}
              </div>
              <div className="truncate text-xs text-zinc-500">
                seen {timeAgo(p.last_seen)}
                {p.rssi !== 0 && ` · rssi ${p.rssi}`}
                {p.serial && ` · ${p.serial.slice(-6)}`}
              </div>
            </div>
            {!p.connected && (
              <Tooltip label={busy ? 'Busy…' : 'Connect'}>
                <Button
                  size="xs"
                  variant={sel ? 'filled' : 'light'}
                  disabled={busy || (plugs.some((q) => q.connected) && !p.connected)}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelect(p.key)
                    void run(() => api.connect(p.key))
                  }}
                >
                  connect
                </Button>
              </Tooltip>
            )}
            {p.connected && (
              <Tooltip label="Disconnect">
                <ActionIcon
                  variant="subtle"
                  color="red"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation()
                    void run(() => api.disconnect(p.key))
                  }}
                >
                  ✕
                </ActionIcon>
              </Tooltip>
            )}
          </div>
        )
      })}
    </section>
  )
}