'use client';

import { useEffect, useRef } from 'react';

type Row = { day: string; registrations: number; ftd: number };
const fields = [['registrations', '#175da0', 'Регистрации'], ['ftd', '#268070', 'FTD']] as const;
const dateLabel = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

export function DailyChart({ days }: { days: Row[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !days.length) return;
    const draw = () => {
      const ctx = surface.getContext('2d');
      if (!ctx) return;
      const width = surface.clientWidth;
      const height = surface.clientHeight;
      const scale = window.devicePixelRatio || 1;
      surface.width = width * scale;
      surface.height = height * scale;
      ctx.scale(scale, scale);
      const left = 32, right = width - 15, top = 15, bottom = height - 27;
      const step = Math.max(1, Math.ceil(Math.max(...days.map(day => Math.max(day.registrations, day.ftd))) / 4));
      const x = (i: number) => days.length === 1 ? (left + right) / 2 : left + (right - left) * i / (days.length - 1);
      const y = (value: number) => bottom - (bottom - top) * value / (4 * step);
      ctx.font = '11px system-ui';
      ctx.fillStyle = '#4a5c70';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let tick = 0; tick <= 4; tick++) {
        const value = tick * step;
        ctx.strokeStyle = '#dbe4ed';
        ctx.beginPath();
        ctx.moveTo(left, y(value)); ctx.lineTo(right, y(value)); ctx.stroke();
        ctx.fillText(String(value), left - 8, y(value));
      }
      ctx.textAlign = 'center';
      const labels = Math.max(2, Math.min(days.length, Math.floor((right - left) / 62)));
      const indexes = new Set(Array.from({ length: labels }, (_, i) => Math.round(i * (days.length - 1) / (labels - 1))));
      for (const i of indexes) ctx.fillText(dateLabel(days[i].day), x(i), bottom + 15);
      for (const [field, color] of fields) {
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = color;
        ctx.beginPath();
        days.forEach((day, i) => i ? ctx.lineTo(x(i), y(day[field])) : ctx.moveTo(x(i), y(day[field])));
        ctx.stroke();
        if (days.length < 60) days.forEach((day, i) => {
          ctx.beginPath(); ctx.arc(x(i), y(day[field]), 2.1, 0, 2 * Math.PI);
          ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
        });
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(surface);
    return () => resize.disconnect();
  }, [days]);

  return <>
    <div className="chart-legend" aria-hidden="true">{fields.map(([field, color, label]) =>
      <span key={field}><i style={{ backgroundColor: color }} />{label}</span>)}</div>
    <canvas ref={canvas} className="daily-chart" aria-label="График регистраций и первых депозитов по дням" role="img" />
    <details className="chart-data"><summary>Значения по дням</summary><div className="table-frame">
      <table><thead><tr><th>День по UTC</th><th>Регистрации</th><th>FTD</th></tr></thead>
        <tbody>{days.map(day => <tr key={day.day}><th scope="row">{day.day}</th><td>{day.registrations}</td><td>{day.ftd}</td></tr>)}</tbody>
      </table>
    </div></details>
  </>;
}
