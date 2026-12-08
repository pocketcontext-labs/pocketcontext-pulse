import { useMemo } from 'react';
import QREncoder from './vendor/qr/index.cjs';
import levels from './vendor/qr/QRErrorCorrectLevel.cjs';

export function QRCode({ value, className }) {
  const shape = useMemo(() => {
    if (!value) return null;
    const qr = new QREncoder(-1, levels.M);
    qr.addData(value);
    qr.make();
    const size = qr.getModuleCount();
    const quietZone = 4;
    const runs = [];
    for (let row = 0; row < size; row += 1) {
      let col = 0;
      while (col < size) {
        if (!qr.isDark(row, col)) {
          col += 1;
          continue;
        }
        const start = col;
        while (col < size && qr.isDark(row, col)) col += 1;
        runs.push(`M${start + quietZone} ${row + quietZone}h${col - start}v1H${start + quietZone}z`);
      }
    }
    return { extent: size + quietZone * 2, path: runs.join('') };
  }, [value]);

  if (!shape) return null;
  return (
    <svg
      className={className}
      viewBox={`0 0 ${shape.extent} ${shape.extent}`}
      role="img"
      aria-label="Scan this QR code to join the event"
      shapeRendering="crispEdges"
    >
      <rect width={shape.extent} height={shape.extent} fill="white" />
      <path d={shape.path} fill="#19231a" />
    </svg>
  );
}
