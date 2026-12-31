import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parse } from "date-fns";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useAuth } from "@/contexts/AuthContext";
import { CONVERSION_TARGETS, conversionBand } from "@/lib/cs-team-performance";
import {
  fetchCsPerformanceTrend, formatTrendValue, initialSeries, isLowSample, lastFullMonthChange, MAX_SERIES, rankMembers, teamAverage,
  toggleSeries, TREND_MAX_MONTHS, TREND_METRICS, trendMembers, trendMonths, trendRange, trendValue,
  type CsTrendRow, type SeriesState, type TrendMember, type TrendMetric,
} from "@/lib/cs-performance-trend";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const PERIODS = [3, 6, TREND_MAX_MONTHS];
const TEAM_COLOR = "hsl(var(--muted-foreground))";
const CARD_CLASS = "rounded-[28px] border border-border bg-card";
const BAND_LABEL = { good: "Good", fair: "Fair", low: "Low", insufficient: "Too few leads to judge" } as const;

const colorOf = (series: SeriesState, id: string) => (series.on.includes(id) ? `hsl(var(--perf-${series.slots[id] + 1}))` : "hsl(var(--muted-foreground) / 0.45)");
const monthDate = (month: string) => parse(month, "yyyy-MM", new Date(2000, 0, 1));
const monthShort = (month: string) => format(monthDate(month), "MMM");
const monthLong = (month: string) => format(monthDate(month), "MMMM yyyy");

type Point = { month: string; partial: boolean; team: number | null; values: Record<string, number | null>; low: Record<string, boolean>; leads: Record<string, number> };
type DotProps = { cx?: number; cy?: number | null; index?: number; payload?: Point };

/** Hollow dot = a rate from too few leads. */
function trendDot(id: string, color: string) {
  return function Dot({ cx, cy, index, payload }: DotProps) {
    const key = `${id}-${index}`;
    if (cx == null || cy == null || payload?.values[id] == null) return <g key={key} />;
    return <circle key={key} cx={cx} cy={cy} r={4} strokeWidth={2} stroke={payload.low[id] ? color : "hsl(var(--card))"} fill={payload.low[id] ? "hsl(var(--card))" : color} />;
  };
}

function TrendTooltip({ active, payload, lines, metric }: { active?: boolean; payload?: { payload: Point }[]; lines: { id: string; name: string; color: string }[]; metric: TrendMetric }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  const shown = lines.filter((line) => point.values[line.id] != null).sort((a, b) => (point.values[b.id] ?? 0) - (point.values[a.id] ?? 0));
  return (
    <div className="rounded-xl border border-border bg-popover px-3 py-2.5 text-xs shadow-md">
      <p className="mb-1.5 font-semibold text-foreground">{monthLong(point.month)}{point.partial && <span className="font-normal text-muted-foreground"> · in progress</span>}</p>
      {shown.map((line) => (
        <p key={line.id} className="flex items-center gap-2 py-0.5 text-muted-foreground">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: line.color }} />
          <span className="mr-3">{line.name}{point.low[line.id] && ` (only ${point.leads[line.id]} leads)`}</span>
          <span className="ml-auto font-semibold tabular-nums text-foreground">{formatTrendValue(point.values[line.id], metric)}</span>
        </p>
      ))}
      {point.team !== null && (
        <p className="mt-1 flex items-center gap-2 border-t border-border/60 pt-1.5 text-muted-foreground">
          <span aria-hidden className="w-2 shrink-0 border-t-2 border-dashed border-muted-foreground" />
          <span className="mr-3">Team average</span><span className="ml-auto font-semibold tabular-nums text-foreground">{formatTrendValue(point.team, metric, true)}</span>
        </p>
      )}
    </div>
  );
}

function TrendChart({ points, lines, metric, label, className }: { points: Point[]; lines: { id: string; name: string; color: string }[]; metric: TrendMetric; label: string; className: string }) {
  return (
    <div role="group" aria-label={label} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 12, right: 28, bottom: 4, left: 0 }}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeOpacity={0.6} />
          <XAxis dataKey="month" tickFormatter={monthShort}
            tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} axisLine={false} tickLine={false} tickMargin={8} padding={{ left: 16, right: 16 }} />
          <YAxis width={48} allowDecimals={false} domain={[0, "auto"]} tickFormatter={(value: number) => (metric === "conversion" ? `${value}%` : value.toLocaleString("en-US"))}
            tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} axisLine={false} tickLine={false} />
          <Tooltip content={<TrendTooltip lines={lines} metric={metric} />} cursor={{ stroke: "hsl(var(--muted-foreground))", strokeOpacity: 0.4 }} />
          <Line name="Team average" dataKey="team" type="linear" stroke={TEAM_COLOR} strokeWidth={2} strokeDasharray="5 5" dot={false} activeDot={false} isAnimationActive={false} />
          {lines.map((line) => (
            <Line key={line.id} name={line.name} dataKey={(point: Point) => point.values[line.id]} type="linear" stroke={line.color} strokeWidth={2}
              dot={trendDot(line.id, line.color)} activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Ranking({ ranked, metric, average, series, focusId, onFocus }: { ranked: TrendMember[]; metric: TrendMetric; average: number | null; series: SeriesState; focusId: string; onFocus: (id: string) => void }) {
  const max = Math.max(1, average ?? 0, ...ranked.map((m) => trendValue(m.period, metric) ?? 0));
  return (
    <ul className="space-y-1">
      {ranked.map((member) => {
        const value = trendValue(member.period, metric);
        const low = isLowSample(member.period, metric);
        return (
          <li key={member.id}>
            <button type="button" aria-pressed={member.id === focusId} onClick={() => onFocus(member.id)}
              className={cn("w-full rounded-xl px-3 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", member.id === focusId && "bg-muted")}>
              <span className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="truncate font-medium text-foreground">{member.name}{low && <span className="ml-2 text-[11px] font-normal text-muted-foreground">only {member.period.totalAdded} leads</span>}</span>
                <span className="font-semibold tabular-nums text-foreground">{formatTrendValue(value, metric)}</span>
              </span>
              <span className="relative mt-1.5 block h-2.5">
                <span className="absolute inset-y-0 left-0 rounded-r" style={{ width: `${((value ?? 0) / max) * 100}%`, backgroundColor: colorOf(series, member.id), opacity: low ? 0.45 : 1 }} />
                {average !== null && <span aria-hidden className="absolute -inset-y-1 border-l-2 border-dashed border-muted-foreground" style={{ left: `min(${(average / max) * 100}%, calc(100% - 2px))` }} />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function ChangeNote({ member, months, metric }: { member: TrendMember; months: string[]; metric: TrendMetric }) {
  const change = lastFullMonthChange(member, months, metric);
  if (change === null) return <p className="text-xs text-muted-foreground">Not enough finished months to show a change.</p>;
  if (change === "too_few") return <p className="text-xs text-muted-foreground">Too few leads in the last two finished months to compare them.</p>;
  const text = metric === "conversion" ? `${Math.abs(change.difference).toFixed(1)} points` : Math.abs(change.difference).toLocaleString("en-US");
  const direction = change.difference > 0 ? "Up" : change.difference < 0 ? "Down" : "No change";
  const Icon = change.difference > 0 ? ArrowUpRight : change.difference < 0 ? ArrowDownRight : ArrowRight;
  // More cancellations is bad news; every other metric is better when it rises.
  const good = metric === "cancelled" ? change.difference < 0 : change.difference > 0;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span className={cn("inline-flex items-center gap-1 font-semibold", change.difference === 0 ? "text-foreground" : good ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
        <Icon aria-hidden className="h-3.5 w-3.5" />{direction}{change.difference !== 0 && ` ${text}`}
      </span>
      <span>in {format(monthDate(change.month), "MMMM")} vs {format(monthDate(change.previous), "MMMM")} ({formatTrendValue(change.from, metric)} → {formatTrendValue(change.to, metric)})</span>
    </p>
  );
}

/** Presentational; `rows` holds up to 12 months, so changing the period needs no new request. */
export function CsPerformanceGraphView({ rows, now, teamWide }: { rows: CsTrendRow[]; now: Date; teamWide: boolean }) {
  const [period, setPeriod] = useState(6);
  const [metric, setMetric] = useState<TrendMetric>("conversion");
  const [picked, setPicked] = useState<SeriesState | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);

  // Colours come from the full 12 months, so they do not change with the period.
  const defaults = useMemo(() => initialSeries(trendMembers(rows, trendMonths(now, TREND_MAX_MONTHS)).map((m) => m.id)), [rows, now]);
  const series = picked ?? defaults;
  const months = useMemo(() => trendMonths(now, period), [now, period]);
  const members = useMemo(() => trendMembers(rows, months), [rows, months]);
  const ranked = useMemo(() => rankMembers(members, metric), [members, metric]);
  const points = useMemo<Point[]>(() => months.map((month, i) => ({
    month, partial: i === months.length - 1,
    team: teamAverage(members.map((m) => m.byMonth[month]), metric),
    values: Object.fromEntries(members.map((m) => [m.id, trendValue(m.byMonth[month], metric)])),
    low: Object.fromEntries(members.map((m) => [m.id, isLowSample(m.byMonth[month], metric)])),
    leads: Object.fromEntries(members.map((m) => [m.id, m.byMonth[month]?.totalAdded ?? 0])),
  })), [members, months, metric]);

  const metricLabel = TREND_METRICS.find((m) => m.key === metric)?.label ?? "";
  const average = teamAverage(members.map((m) => m.period), metric);
  const focus = members.find((m) => m.id === focused) ?? ranked[0];
  const lineOf = (m: TrendMember) => ({ id: m.id, name: m.name, color: colorOf(series, m.id) });
  const full = series.on.length >= MAX_SERIES;

  return (
    <section className="space-y-6" aria-label="Performance Graph">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <ToggleGroup type="single" value={String(period)} onValueChange={(value) => value && setPeriod(Number(value))} aria-label="Period" className="justify-start rounded-xl border border-border bg-muted p-1">
          {PERIODS.map((value) => <ToggleGroupItem key={value} value={String(value)} size="sm" className="rounded-lg px-3 text-xs data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-sm">{value} months</ToggleGroupItem>)}
        </ToggleGroup>
        <ToggleGroup type="single" value={metric} onValueChange={(value) => value && setMetric(value as TrendMetric)} aria-label="Metric" className="flex-wrap justify-start rounded-xl border border-border bg-muted p-1">
          {TREND_METRICS.map(({ key, label }) => <ToggleGroupItem key={key} value={key} size="sm" className="rounded-lg px-3 text-xs data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-sm">{label}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>

      {!focus ? (
        <Card className={CARD_CLASS}><CardContent className="py-12 text-center text-sm text-muted-foreground">No leads added by CS or CS Admin in the last {period} months.</CardContent></Card>
      ) : (
        <>
          <Card className={CARD_CLASS}>
            <CardContent className="space-y-4 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-[-0.02em]">{metricLabel} by month</h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {metric === "conversion" ? "Jobs completed ÷ leads added. " : ""}Leads count in the month they were added, so recent months can still change as jobs finish. {format(now, "MMMM")} is still in progress.
                    {!teamWide && " Based only on the leads you can access."}
                  </p>
                </div>
                <Button type="button" variant="outline" size="sm" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>{showTable ? "View as graph" : "View as table"}</Button>
              </div>

              {showTable ? (
                <div className="overflow-x-auto">
                  <Table aria-label={`${metricLabel} by month`}>
                    <TableHeader><TableRow className="hover:bg-transparent">
                      <TableHead>Team member</TableHead>
                      {points.map((p) => <TableHead key={p.month} className="whitespace-nowrap text-right">{format(monthDate(p.month), "MMM yyyy")}{p.partial && " (so far)"}</TableHead>)}
                    </TableRow></TableHeader>
                    <TableBody>
                      {members.map((m) => (
                        <TableRow key={m.id}>
                          <TableCell className="whitespace-nowrap font-medium">{m.name}</TableCell>
                          {points.map((p) => <TableCell key={p.month} className={cn("text-right tabular-nums", p.low[m.id] && "text-muted-foreground")}>{formatTrendValue(p.values[m.id], metric)}{p.low[m.id] && "*"}</TableCell>)}
                        </TableRow>
                      ))}
                      <TableRow><TableCell className="whitespace-nowrap font-medium text-muted-foreground">Team average</TableCell>{points.map((p) => <TableCell key={p.month} className="text-right tabular-nums text-muted-foreground">{formatTrendValue(p.team, metric, true)}</TableCell>)}</TableRow>
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <>
                  <TrendChart points={points} lines={members.filter((m) => series.on.includes(m.id)).map(lineOf)} metric={metric} label={`${metricLabel} by month, one line per team member`} className="h-[340px]" />
                  <div role="group" aria-label="Show or hide team members" className="flex flex-wrap gap-2">
                    {members.map((m) => {
                      const on = series.on.includes(m.id);
                      return (
                        <button key={m.id} type="button" aria-pressed={on} disabled={!on && full} title={!on && full ? `Hide someone first: up to ${MAX_SERIES} lines at once` : undefined}
                          onClick={() => setPicked(toggleSeries(series, m.id))}
                          className={cn("inline-flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50", on ? "text-foreground" : "text-muted-foreground line-through")}>
                          <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: colorOf(series, m.id) }} />{m.name}
                        </button>
                      );
                    })}
                    <span className="inline-flex items-center gap-2 px-2 text-xs text-muted-foreground"><span aria-hidden className="w-4 border-t-2 border-dashed border-muted-foreground" />Team average</span>
                  </div>
                </>
              )}
              {metric === "conversion" && <p className="text-[11px] text-muted-foreground">{showTable ? "* " : "Hollow dot: "}fewer than {CONVERSION_TARGETS.minLeads} leads that month, too few to judge.</p>}
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className={CARD_CLASS}>
              <CardContent className="space-y-4 p-6">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-[-0.02em]">Ranking, last {period} months</h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {metricLabel}, highest first{metric === "cancelled" && " (lower is better)"}. Dashed line: team average{average !== null && ` ${formatTrendValue(average, metric, true)}`}. {ranked.some((m) => isLowSample(m.period, metric)) && ` People with fewer than ${CONVERSION_TARGETS.minLeads} leads are listed last.`} Choose a person to see their details.
                  </p>
                </div>
                <Ranking ranked={ranked} metric={metric} average={average} series={series} focusId={focus.id} onFocus={setFocused} />
              </CardContent>
            </Card>

            <Card className={CARD_CLASS}>
              <CardContent className="space-y-4 p-6">
                <div aria-live="polite">
                  <h2 className="text-[16px] font-semibold tracking-[-0.02em]">{focus.name} <span className="text-xs font-normal text-muted-foreground">{focus.role} · last {period} months</span></h2>
                  <div className="mt-1"><ChangeNote member={focus} months={months} metric={metric} /></div>
                </div>
                <dl aria-label={`${focus.name} totals`} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {TREND_METRICS.map(({ key, label }) => (
                    <div key={key} className="rounded-xl bg-muted/60 px-3 py-2">
                      <dt className="text-[11px] text-muted-foreground">{label}</dt>
                      <dd className="text-lg font-bold tabular-nums">{formatTrendValue(trendValue(focus.period, key), key)}</dd>
                      {key === "conversion" && <dd className="text-[11px] text-muted-foreground">{BAND_LABEL[conversionBand(focus.period)]}</dd>}
                    </div>
                  ))}
                </dl>
                <TrendChart points={points} lines={[{ ...lineOf(focus), color: series.on.includes(focus.id) ? colorOf(series, focus.id) : "hsl(var(--foreground))" }]} metric={metric} label={`${focus.name}: ${metricLabel} by month against the team average`} className="h-[200px]" />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}

type Fallback = { rows: CsTrendRow[]; isPending: boolean; isError: boolean; refetch: () => void };

/** `fallback` serves Analytics users without the team-wide grant, from leads they can already read. */
export function CsPerformanceGraph({ teamWide, fallback }: { teamWide: boolean; fallback: Fallback }) {
  const { user } = useAuth();
  const [now] = useState(() => new Date());
  const { startMs, endMs } = useMemo(() => trendRange(now), [now]);
  const team = useQuery({
    queryKey: ["analytics-cs-team-performance-trend", user?.id, startMs, endMs],
    enabled: teamWide,
    queryFn: () => fetchCsPerformanceTrend(startMs, endMs),
  });
  const isPending = teamWide ? team.isPending : fallback.isPending;
  const error = teamWide ? team.error?.message : fallback.isError ? "The Performance Graph could not be loaded. Retry in a moment." : undefined;

  if (error) {
    return (
      <Card className={CARD_CLASS}><CardContent role="alert" className="space-y-3 py-12 text-center text-sm text-destructive">
        <p>{error}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => (teamWide ? void team.refetch() : fallback.refetch())}>Retry</Button>
      </CardContent></Card>
    );
  }
  if (isPending) return <div role="status" aria-label="Loading Performance Graph" className="space-y-6"><Skeleton className="h-10 w-full max-w-xl rounded-xl" /><Skeleton className="h-[420px] w-full rounded-[28px]" /></div>;
  return <CsPerformanceGraphView rows={teamWide ? team.data ?? [] : fallback.rows} now={now} teamWide={teamWide} />;
}
