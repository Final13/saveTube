"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type MouseEvent } from "react";

interface MetricsData {
  window: string;
  summary: {
    total: number;
    blocked: number;
    forbidden: number;
    errors: number;
    avg_ms: number;
    unique_ips: number;
  };
  timeseries: Array<{
    bucket: number;
    total: number;
    blocked: number;
    forbidden: number;
    errors: number;
    avg_ms: number;
  }>;
  downloads: {
    summary: { total: number; site: number; max: number };
    timeseries: Array<{ bucket: number; site: number; max: number }>;
  };
  consents: {
    summary: {
      total: number;
      chat: number;
      webapp: number;
      savetube: number;
      rutster: number;
      unattributed: number;
    };
    timeseries: Array<{
      bucket: number;
      chat: number;
      webapp: number;
      savetube: number;
      rutster: number;
      unattributed: number;
    }>;
  };
  subscriptions: {
    summary: {
      total: number;
      totalRub: number;
      site: number;
      max: number;
      unattributed: number;
      siteRub: number;
      maxRub: number;
      unattributedRub: number;
    };
    timeseries: Array<{
      bucket: number;
      site: number;
      max: number;
      unattributed: number;
      siteRub: number;
      maxRub: number;
      unattributedRub: number;
    }>;
  };
  topIps: Array<{ ip: string; total: number; blocked: number; forbidden: number }>;
  suspiciousIps: Array<{ ip: string; total: number; blocked: number; forbidden: number }>;
  routes: Array<{ route: string; total: number; errors: number; avg_ms: number }>;
  live: {
    streams: Array<{ key: string; count: number }>;
    queue: { queued: number; running: number; concurrency: number; maxQueue: number };
    uptimeSec: number;
  };
}

const WINDOWS = [
  { key: "15m", label: "15 минут" },
  { key: "1h", label: "Час" },
  { key: "6h", label: "6 часов" },
  { key: "24h", label: "Сутки" },
  { key: "3d", label: "3 дня" },
];

const REFRESH_MS = 30_000;

export default function MetricsDashboard({ email }: { email: string }) {
  const router = useRouter();
  const [windowKey, setWindowKey] = useState("1h");
  const [data, setData] = useState<MetricsData | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (w: string) => {
    try {
      const response = await fetch(`/api/admin/metrics?window=${w}`, { cache: "no-store" });
      if (!response.ok) {
        setError(response.status === 403 ? "Сессия истекла, войдите снова." : "Ошибка загрузки.");
        return;
      }
      setData((await response.json()) as MetricsData);
      setError("");
    } catch {
      setError("Ошибка сети.");
    }
  }, []);

  useEffect(() => {
    // Первый запрос — через setTimeout, чтобы не дёргать setState прямо в теле эффекта (lint)
    const initial = setTimeout(() => void load(windowKey), 0);
    const timer = setInterval(() => void load(windowKey), REFRESH_MS);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [windowKey, load]);

  async function handleLogout() {
    await fetch("/api/admin/logout", { method: "POST" });
    router.refresh();
  }

  const activeStreams = data?.live.streams.reduce((sum, s) => sum + s.count, 0) ?? 0;

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-1">
          {WINDOWS.map((w) => (
            <button
              key={w.key}
              onClick={() => setWindowKey(w.key)}
              className={`rounded-md px-3 py-1.5 text-sm ${
                windowKey === w.key
                  ? "bg-sky-600 font-semibold text-white"
                  : "text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400">обновляется каждые 30 с</span>
        <div className="ml-auto flex items-center gap-3">
          <span className="text-sm text-slate-500 dark:text-zinc-400">{email}</span>
          <button
            onClick={handleLogout}
            className="rounded-lg border border-slate-300 dark:border-zinc-700 px-3 py-1.5 text-sm text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            Выйти
          </button>
        </div>
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

      {!data && !error && (
        <p className="mt-6 text-sm text-slate-500 dark:text-zinc-400">Загрузка…</p>
      )}

      {data && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-6">
            <Card label="Запросов" value={String(data.summary.total)} />
            <Card label="Видео" value={String(data.downloads.summary.total)} />
            <Card label="Сайт, видео" value={String(data.downloads.summary.site)} />
            <Card label="MAX, видео" value={String(data.downloads.summary.max)} />
            <Card label="Согласия" value={String(data.consents.summary.total)} />
            <Card label="В чате" value={String(data.consents.summary.chat)} />
            <Card label="В миниаппе" value={String(data.consents.summary.webapp)} />
            <Card label="Из SaveTube" value={String(data.consents.summary.savetube)} />
            <Card label="Из Rutster" value={String(data.consents.summary.rutster)} />
            <Card label="Уникальных IP" value={String(data.summary.unique_ips)} />
            <Card
              label="Отклонено (429)"
              value={String(data.summary.blocked)}
              tone={data.summary.blocked > 0 ? "warn" : undefined}
            />
            <Card
              label="Отказы (403)"
              value={String(data.summary.forbidden)}
              tone={data.summary.forbidden > 0 ? "warn" : undefined}
            />
            <Card
              label="Ошибки (5xx)"
              value={String(data.summary.errors)}
              tone={data.summary.errors > 0 ? "bad" : undefined}
            />
            <Card label="Среднее время" value={`${data.summary.avg_ms} мс`} />
            <Card
              label="Стримов сейчас"
              value={String(activeStreams)}
              tone={activeStreams > 0 ? "ok" : undefined}
            />
            <Card
              label="Очередь задач"
              value={`${data.live.queue.running + data.live.queue.queued} / ${data.live.queue.maxQueue}`}
              tone={
                data.live.queue.queued > 0 ? "warn" : data.live.queue.running > 0 ? "ok" : undefined
              }
            />
            <Card label="Аптайм" value={formatUptime(data.live.uptimeSec)} />
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
              Нагрузка по времени
            </h2>
            <Chart series={data.timeseries} windowKey={windowKey} />
            <div className="mt-2 flex gap-4 text-xs text-slate-500 dark:text-zinc-400">
              <Legend color="#0284c7" label="все запросы" />
              <Legend color="#d97706" label="429 + 403 (лимиты/отказы)" />
              <Legend color="#dc2626" label="5xx (ошибки)" />
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
              Скачанные видео по источникам
            </h2>
            <DownloadChart series={data.downloads.timeseries} windowKey={windowKey} />
            <div className="mt-2 flex gap-4 text-xs text-slate-500 dark:text-zinc-400">
              <Legend color="#0284c7" label="Сайт" />
              <Legend color="#8b5cf6" label="MAX" />
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Завершённые скачивания видео, аудио не учитывается. На сайте — готовый файл передан
              браузеру, в MAX — успешно отправлен пользователю. Старые события запуска не входят в
              показатель.
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
              Принятия согласия по сайтам
            </h2>
            <ConsentChart series={data.consents.timeseries} windowKey={windowKey} />
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500 dark:text-zinc-400">
              <Legend color="#0284c7" label="SaveTube" />
              <Legend color="#8b5cf6" label="Rutster" />
              <Legend color="#94a3b8" label="Без источника" />
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Источник — первый переход в бота по размеченной ссылке. Старые события не размечаются
              задним числом.
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                Подписки по каналам
              </h2>
              <span className="text-xs text-slate-400">
                Всего: {data.subscriptions.summary.total}
              </span>
            </div>
            <ChannelChart
              series={data.subscriptions.timeseries}
              windowKey={windowKey}
              metric="count"
            />
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500 dark:text-zinc-400">
              <Legend color="#0284c7" label={`Сайт: ${data.subscriptions.summary.site}`} />
              <Legend color="#8b5cf6" label={`MAX: ${data.subscriptions.summary.max}`} />
              <Legend
                color="#94a3b8"
                label={`Автопродления сайта: ${data.subscriptions.summary.unattributed}`}
              />
            </div>
            <p className="mt-2 text-xs text-slate-400">
              Учитываются оплаченные оформления и автопродления за интервал точки. Автопродление
              сохраняет известный канал предыдущего платежа; отдельная серая серия — продления
              подписок, оформленных на сайте до появления MAX.
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                Выручка по каналам, ₽
              </h2>
              <span className="text-xs text-slate-400">
                Всего: {data.subscriptions.summary.totalRub} ₽
              </span>
            </div>
            <ChannelChart
              series={data.subscriptions.timeseries}
              windowKey={windowKey}
              metric="rub"
            />
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500 dark:text-zinc-400">
              <Legend color="#0284c7" label={`Сайт: ${data.subscriptions.summary.siteRub} ₽`} />
              <Legend color="#8b5cf6" label={`MAX: ${data.subscriptions.summary.maxRub} ₽`} />
              <Legend
                color="#94a3b8"
                label={`Автопродления сайта: ${data.subscriptions.summary.unattributedRub} ₽`}
              />
            </div>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <IpTable
              title="Подозрительные IP (много отказов)"
              rows={data.suspiciousIps}
              highlight
            />
            <IpTable title="Топ IP по запросам" rows={data.topIps} />
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">Роуты</h2>
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400">
                  <th className="py-1 pr-4 font-medium">Роут</th>
                  <th className="py-1 pr-4 font-medium">Запросов</th>
                  <th className="py-1 pr-4 font-medium">Ошибки</th>
                  <th className="py-1 font-medium">Среднее время</th>
                </tr>
              </thead>
              <tbody>
                {data.routes.map((r) => (
                  <tr
                    key={r.route}
                    className="border-t border-slate-100 dark:border-zinc-800 text-slate-700 dark:text-zinc-200"
                  >
                    <td className="py-1.5 pr-4 font-mono text-xs">{r.route}</td>
                    <td className="py-1.5 pr-4">{r.total}</td>
                    <td
                      className={`py-1.5 pr-4 ${r.errors > 0 ? "font-semibold text-red-600" : ""}`}
                    >
                      {r.errors}
                    </td>
                    <td className="py-1.5">{r.avg_ms} мс</td>
                  </tr>
                ))}
                {data.routes.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-3 text-center text-slate-400">
                      Нет данных за выбранный период
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Card({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "warn" | "bad" | "ok";
}) {
  const color =
    tone === "bad"
      ? "text-red-600"
      : tone === "warn"
        ? "text-amber-600"
        : tone === "ok"
          ? "text-emerald-600"
          : "text-slate-900 dark:text-zinc-100";
  return (
    <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 shadow-sm">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`mt-1 text-lg font-bold ${color}`}>{value}</p>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="inline-block h-0.5 w-4" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function IpTable({
  title,
  rows,
  highlight,
}: {
  title: string;
  rows: Array<{ ip: string; total: number; blocked: number; forbidden: number }>;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border bg-white dark:bg-zinc-900 p-4 shadow-sm dark:bg-zinc-900 ${
        highlight
          ? "border-amber-200 dark:border-amber-900"
          : "border-slate-200 dark:border-zinc-800"
      }`}
    >
      <h2 className="text-sm font-semibold text-slate-700 dark:text-zinc-200">{title}</h2>
      <table className="mt-2 w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-slate-400">
            <th className="py-1 pr-4 font-medium">IP</th>
            <th className="py-1 pr-4 font-medium">Запросов</th>
            <th className="py-1 pr-4 font-medium">429</th>
            <th className="py-1 font-medium">403</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.ip}
              className="border-t border-slate-100 dark:border-zinc-800 text-slate-700 dark:text-zinc-200"
            >
              <td className="py-1.5 pr-4 font-mono text-xs">{r.ip}</td>
              <td className="py-1.5 pr-4">{r.total}</td>
              <td className={`py-1.5 pr-4 ${r.blocked > 0 ? "font-semibold text-amber-600" : ""}`}>
                {r.blocked}
              </td>
              <td className={`py-1.5 ${r.forbidden > 0 ? "font-semibold text-red-600" : ""}`}>
                {r.forbidden}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={4} className="py-3 text-center text-slate-400">
                Нет данных за выбранный период
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const CHART_W = 760;
const CHART_H = 200;
const PAD = { top: 10, right: 10, bottom: 24, left: 40 };

interface TooltipLine {
  label: string;
  value: string;
}

interface TooltipState {
  x: number;
  y: number;
  time: string;
  lines: TooltipLine[];
}

function useChartTooltip<T>(
  series: T[],
  getX: (point: T) => number,
  format: (point: T) => { time: string; lines: TooltipLine[] },
) {
  const [state, setState] = useState<TooltipState | null>(null);
  const onMouseMove = (event: MouseEvent<SVGSVGElement>) => {
    if (series.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const mouseX = (event.clientX - rect.left) * (CHART_W / rect.width);
    const closest = series.reduce((best, point) =>
      Math.abs(getX(point) - mouseX) < Math.abs(getX(best) - mouseX) ? point : best,
    );
    const { time, lines } = format(closest);
    const x = Math.max(8, Math.min(event.clientX - rect.left + 12, rect.width - 230));
    const y = Math.max(8, event.clientY - rect.top - 64);
    setState({ x, y, time, lines });
  };
  const onMouseLeave = () => setState(null);
  const tooltip = state ? (
    <div
      className="pointer-events-none absolute z-20 min-w-40 max-w-56 rounded-lg bg-slate-900/95 px-3 py-2 text-xs text-white shadow-lg dark:bg-zinc-100 dark:text-zinc-900"
      style={{ left: state.x, top: state.y }}
    >
      <p className="mb-1 font-semibold">{state.time}</p>
      {state.lines.map((line) => (
        <p key={line.label}>
          {line.label}: <b>{line.value}</b>
        </p>
      ))}
    </div>
  ) : null;
  return { tooltip, onMouseMove, onMouseLeave };
}

function formatTooltipTime(ms: number, bucketMs: number): string {
  const day = new Date(ms).toLocaleDateString("ru-RU", { day: "numeric", month: "numeric" });
  const nextDay = new Date(ms + bucketMs).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "numeric",
  });
  if (day !== nextDay) return `${formatTime(ms, true)}–${formatTime(ms + bucketMs, true)}`;
  return `${day}, ${formatTime(ms, false)}–${formatTime(ms + bucketMs, false)}`;
}

function bucketMsForWindow(windowKey: string): number {
  switch (windowKey) {
    case "15m":
    case "1h":
      return 60_000;
    case "6h":
      return 5 * 60_000;
    case "24h":
      return 15 * 60_000;
    case "3d":
      return 60 * 60_000;
    default:
      return 60_000;
  }
}

// Простой SVG-график без внешних зависимостей: все запросы, отказы (429+403), ошибки (5xx)
function Chart({ series, windowKey }: { series: MetricsData["timeseries"]; windowKey: string }) {
  const plotW = CHART_W - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const maxY = Math.max(1, ...series.map((p) => p.total));
  const minX = series[0]?.bucket ?? 0;
  const maxX = series[series.length - 1]?.bucket ?? 0;
  const spanX = Math.max(1, maxX - minX);

  const x = (bucket: number) => PAD.left + ((bucket - minX) / spanX) * plotW;
  const y = (value: number) => PAD.top + plotH - (value / maxY) * plotH;

  const line = (pick: (p: MetricsData["timeseries"][number]) => number) =>
    series.map((p) => `${x(p.bucket).toFixed(1)},${y(pick(p)).toFixed(1)}`).join(" ");

  const gridValues = [0.25, 0.5, 0.75, 1].map((f) => Math.round(maxY * f));
  const showDate = windowKey === "24h" || windowKey === "3d";
  const bucketMs = bucketMsForWindow(windowKey);
  const chartTooltip = useChartTooltip(
    series,
    (point) => x(point.bucket),
    (point) => ({
      time: formatTooltipTime(point.bucket, bucketMs),
      lines: [
        { label: "Все запросы", value: String(point.total) },
        { label: "Отказы (429 + 403)", value: String(point.blocked + point.forbidden) },
        { label: "Ошибки (5xx)", value: String(point.errors) },
      ],
    }),
  );

  if (series.length === 0) {
    return (
      <p className="mt-4 text-center text-sm text-slate-400">Нет данных за выбранный период</p>
    );
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="mt-2 w-full cursor-crosshair"
        onMouseMove={chartTooltip.onMouseMove}
        onMouseLeave={chartTooltip.onMouseLeave}
      >
        {gridValues.map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={CHART_W - PAD.right}
              y1={y(v)}
              y2={y(v)}
              stroke="#e2e8f0"
              className="dark:stroke-zinc-700"
              strokeWidth="1"
            />
            <text x={PAD.left - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">
              {v}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={CHART_H - 6} fontSize="10" fill="#94a3b8">
          {formatTime(minX, showDate)}
        </text>
        <text x={CHART_W - PAD.right} y={CHART_H - 6} textAnchor="end" fontSize="10" fill="#94a3b8">
          {formatTime(maxX, showDate)}
        </text>
        <polyline points={line((p) => p.total)} fill="none" stroke="#0284c7" strokeWidth="2" />
        <polyline
          points={line((p) => p.blocked + p.forbidden)}
          fill="none"
          stroke="#d97706"
          strokeWidth="2"
        />
        <polyline points={line((p) => p.errors)} fill="none" stroke="#dc2626" strokeWidth="2" />
      </svg>
      {chartTooltip.tooltip}
    </div>
  );
}

function DownloadChart({
  series,
  windowKey,
}: {
  series: MetricsData["downloads"]["timeseries"];
  windowKey: string;
}) {
  const plotW = CHART_W - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const maxY = Math.max(1, ...series.flatMap((point) => [point.site, point.max]));
  const minX = series[0]?.bucket ?? 0;
  const maxX = series[series.length - 1]?.bucket ?? 0;
  const spanX = Math.max(1, maxX - minX);
  const x = (bucket: number) => PAD.left + ((bucket - minX) / spanX) * plotW;
  const y = (value: number) => PAD.top + plotH - (value / maxY) * plotH;
  const line = (pick: (point: MetricsData["downloads"]["timeseries"][number]) => number) =>
    series.map((point) => `${x(point.bucket).toFixed(1)},${y(pick(point)).toFixed(1)}`).join(" ");
  const gridValues = [0.25, 0.5, 0.75, 1].map((fraction) => Math.round(maxY * fraction));
  const showDate = windowKey === "24h" || windowKey === "3d";
  const bucketMs = bucketMsForWindow(windowKey);
  const chartTooltip = useChartTooltip(
    series,
    (point) => x(point.bucket),
    (point) => ({
      time: formatTooltipTime(point.bucket, bucketMs),
      lines: [
        { label: "Сайт, видео", value: String(point.site) },
        { label: "MAX, видео", value: String(point.max) },
        { label: "Всего, видео", value: String(point.site + point.max) },
      ],
    }),
  );

  if (series.length === 0) {
    return (
      <p className="mt-4 text-center text-sm text-slate-400">
        Нет скачанных видео за выбранный период
      </p>
    );
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="mt-2 w-full cursor-crosshair"
        onMouseMove={chartTooltip.onMouseMove}
        onMouseLeave={chartTooltip.onMouseLeave}
      >
        {gridValues.map((value) => (
          <g key={value}>
            <line
              x1={PAD.left}
              x2={CHART_W - PAD.right}
              y1={y(value)}
              y2={y(value)}
              stroke="#e2e8f0"
              className="dark:stroke-zinc-700"
              strokeWidth="1"
            />
            <text x={PAD.left - 6} y={y(value) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">
              {value}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={CHART_H - 6} fontSize="10" fill="#94a3b8">
          {formatTime(minX, showDate)}
        </text>
        <text x={CHART_W - PAD.right} y={CHART_H - 6} textAnchor="end" fontSize="10" fill="#94a3b8">
          {formatTime(maxX, showDate)}
        </text>
        <polyline
          points={line((point) => point.site)}
          fill="none"
          stroke="#0284c7"
          strokeWidth="2"
        />
        <polyline
          points={line((point) => point.max)}
          fill="none"
          stroke="#8b5cf6"
          strokeWidth="2"
        />
      </svg>
      {chartTooltip.tooltip}
    </div>
  );
}

function ConsentChart({
  series,
  windowKey,
}: {
  series: MetricsData["consents"]["timeseries"];
  windowKey: string;
}) {
  const plotW = CHART_W - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const maxY = Math.max(
    1,
    ...series.flatMap((point) => [point.savetube, point.rutster, point.unattributed]),
  );
  const minX = series[0]?.bucket ?? 0;
  const maxX = series[series.length - 1]?.bucket ?? 0;
  const spanX = Math.max(1, maxX - minX);
  const x = (bucket: number) => PAD.left + ((bucket - minX) / spanX) * plotW;
  const y = (value: number) => PAD.top + plotH - (value / maxY) * plotH;
  const line = (pick: (point: MetricsData["consents"]["timeseries"][number]) => number) =>
    series.map((point) => `${x(point.bucket).toFixed(1)},${y(pick(point)).toFixed(1)}`).join(" ");
  const gridValues = [0.25, 0.5, 0.75, 1].map((fraction) => Math.round(maxY * fraction));
  const showDate = windowKey === "24h" || windowKey === "3d";
  const bucketMs = bucketMsForWindow(windowKey);
  const chartTooltip = useChartTooltip(
    series,
    (point) => x(point.bucket),
    (point) => ({
      time: formatTooltipTime(point.bucket, bucketMs),
      lines: [
        { label: "SaveTube, принятий", value: String(point.savetube) },
        { label: "Rutster, принятий", value: String(point.rutster) },
        { label: "Без источника, принятий", value: String(point.unattributed) },
        {
          label: "Всего, принятий",
          value: String(point.savetube + point.rutster + point.unattributed),
        },
      ],
    }),
  );

  if (series.length === 0) {
    return (
      <p className="mt-4 text-center text-sm text-slate-400">Нет принятий за выбранный период</p>
    );
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="mt-2 w-full cursor-crosshair"
        onMouseMove={chartTooltip.onMouseMove}
        onMouseLeave={chartTooltip.onMouseLeave}
      >
        {gridValues.map((value) => (
          <g key={value}>
            <line
              x1={PAD.left}
              x2={CHART_W - PAD.right}
              y1={y(value)}
              y2={y(value)}
              stroke="#e2e8f0"
              className="dark:stroke-zinc-700"
              strokeWidth="1"
            />
            <text x={PAD.left - 6} y={y(value) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">
              {value}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={CHART_H - 6} fontSize="10" fill="#94a3b8">
          {formatTime(minX, showDate)}
        </text>
        <text x={CHART_W - PAD.right} y={CHART_H - 6} textAnchor="end" fontSize="10" fill="#94a3b8">
          {formatTime(maxX, showDate)}
        </text>
        <polyline
          points={line((point) => point.savetube)}
          fill="none"
          stroke="#0284c7"
          strokeWidth="2"
        />
        <polyline
          points={line((point) => point.rutster)}
          fill="none"
          stroke="#8b5cf6"
          strokeWidth="2"
        />
        <polyline
          points={line((point) => point.unattributed)}
          fill="none"
          stroke="#94a3b8"
          strokeWidth="2"
        />
      </svg>
      {chartTooltip.tooltip}
    </div>
  );
}

function ChannelChart({
  series,
  windowKey,
  metric,
}: {
  series: MetricsData["subscriptions"]["timeseries"];
  windowKey: string;
  metric: "count" | "rub";
}) {
  const plotW = CHART_W - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const valueKey = metric === "rub" ? "Rub" : "";
  const getValue = (
    point: MetricsData["subscriptions"]["timeseries"][number],
    channel: "site" | "max" | "unattributed",
  ) => point[`${channel}${valueKey}`];
  const maxY = Math.max(
    1,
    ...series.flatMap((point) => [
      getValue(point, "site"),
      getValue(point, "max"),
      getValue(point, "unattributed"),
    ]),
  );
  const minX = series[0]?.bucket ?? 0;
  const maxX = series[series.length - 1]?.bucket ?? 0;
  const spanX = Math.max(1, maxX - minX);
  const x = (bucket: number) => PAD.left + ((bucket - minX) / spanX) * plotW;
  const y = (value: number) => PAD.top + plotH - (value / maxY) * plotH;
  const line = (channel: "site" | "max" | "unattributed") =>
    series
      .map((point) => `${x(point.bucket).toFixed(1)},${y(getValue(point, channel)).toFixed(1)}`)
      .join(" ");
  const gridValues = [0.25, 0.5, 0.75, 1].map((fraction) => Math.round(maxY * fraction));
  const showDate = windowKey === "24h" || windowKey === "3d";
  const bucketMs = bucketMsForWindow(windowKey);
  const unit = metric === "rub" ? "₽" : "подписок";
  const chartTooltip = useChartTooltip(
    series,
    (point) => x(point.bucket),
    (point) => ({
      time: formatTooltipTime(point.bucket, bucketMs),
      lines: [
        { label: `Сайт, ${unit}`, value: String(getValue(point, "site")) },
        { label: `MAX, ${unit}`, value: String(getValue(point, "max")) },
        {
          label: `Автопродления сайта, ${unit}`,
          value: String(getValue(point, "unattributed")),
        },
        {
          label: `Всего, ${unit}`,
          value: String(
            getValue(point, "site") + getValue(point, "max") + getValue(point, "unattributed"),
          ),
        },
      ],
    }),
  );

  if (series.length === 0) {
    return (
      <p className="mt-4 text-center text-sm text-slate-400">
        Нет оплаченных подписок за выбранный период
      </p>
    );
  }

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="mt-2 w-full cursor-crosshair"
        onMouseMove={chartTooltip.onMouseMove}
        onMouseLeave={chartTooltip.onMouseLeave}
      >
        {gridValues.map((value) => (
          <g key={value}>
            <line
              x1={PAD.left}
              x2={CHART_W - PAD.right}
              y1={y(value)}
              y2={y(value)}
              stroke="#e2e8f0"
              className="dark:stroke-zinc-700"
              strokeWidth="1"
            />
            <text x={PAD.left - 6} y={y(value) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">
              {metric === "rub" ? `${value} ₽` : value}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={CHART_H - 6} fontSize="10" fill="#94a3b8">
          {formatTime(minX, showDate)}
        </text>
        <text x={CHART_W - PAD.right} y={CHART_H - 6} textAnchor="end" fontSize="10" fill="#94a3b8">
          {formatTime(maxX, showDate)}
        </text>
        <polyline points={line("site")} fill="none" stroke="#0284c7" strokeWidth="2" />
        <polyline points={line("max")} fill="none" stroke="#8b5cf6" strokeWidth="2" />
        <polyline points={line("unattributed")} fill="none" stroke="#94a3b8" strokeWidth="2" />
      </svg>
      {chartTooltip.tooltip}
    </div>
  );
}

function formatTime(ms: number, withDate: boolean): string {
  const date = new Date(ms);
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (!withDate) return time;
  return `${date.toLocaleDateString("ru-RU", { day: "numeric", month: "numeric" })} ${time}`;
}

function formatUptime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}д ${hours % 24}ч`;
  if (hours > 0) return `${hours}ч ${minutes}м`;
  return `${minutes}м`;
}
