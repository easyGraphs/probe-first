/**
 * Palette icons for parts whose symbol is too large or too detailed to read
 * when scaled down. Each is drawn in a 48 × 32 box centred on (0,0).
 */
const ink = { fill: 'none', stroke: 'var(--ink)', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const body = { ...ink, fill: 'var(--chip)' } as const;
const RED = '#ff5d5d';
const GREEN = '#3ddc97';
const BLUE = '#5aa9ff';

export const RangerIcon = () => (
  <>
    <rect x={-20} y={-11} width={40} height={22} rx={3} {...body} />
    <circle cx={-9} cy={0} r={6.5} {...ink} />
    <circle cx={9} cy={0} r={6.5} {...ink} />
    <circle cx={-9} cy={0} r={2.5} fill="var(--ink)" opacity={0.5} />
    <circle cx={9} cy={0} r={2.5} fill="var(--ink)" opacity={0.5} />
  </>
);

export const DhtIcon = () => (
  <>
    <rect x={-10} y={-14} width={20} height={22} rx={2.5} {...body} />
    <path d="M-5.5 -9.5H5.5M-5.5 -5H5.5M-5.5 -0.5H5.5M-5.5 4H5.5" {...ink} strokeWidth={1.1} opacity={0.7} />
    <path d="M-6 8V15M0 8V15M6 8V15" {...ink} />
  </>
);

export const PirIcon = () => (
  <>
    <rect x={-16} y={2} width={32} height={10} rx={2} {...body} />
    <path d="M-11 2A11 11 0 0 1 11 2Z" {...body} />
    <path d="M0 -9V2M-6.5 -6.5Q-4 -2 -4.5 2M6.5 -6.5Q4 -2 4.5 2" {...ink} strokeWidth={0.9} opacity={0.7} />
  </>
);

export const EncoderIcon = () => (
  <>
    <circle cx={0} cy={0} r={10} {...body} />
    <path d="M0 -9V-4" stroke={GREEN} strokeWidth={2.4} strokeLinecap="round" />
    <path d="M-12.5 -9.5A15.5 15.5 0 0 0 -12.5 9.5M12.5 -9.5A15.5 15.5 0 0 1 12.5 9.5" {...ink} strokeWidth={1.1} />
    <path d="M-15 6.5L-12.5 9.5L-9.5 7.5M15 6.5L12.5 9.5L9.5 7.5" {...ink} strokeWidth={1.1} />
  </>
);

export const RgbLedIcon = () => (
  <>
    <path d="M-20 -8H-9M-20 0H-9M-20 8H-9M9 0H20" {...ink} />
    <circle cx={0} cy={0} r={11} {...body} />
    <circle cx={0} cy={-4.5} r={3.6} fill={RED} />
    <circle cx={-4.2} cy={2.8} r={3.6} fill={GREEN} />
    <circle cx={4.2} cy={2.8} r={3.6} fill={BLUE} />
  </>
);

export const PixelIcon = () => (
  <>
    <path d="M-20 0H-10M10 0H20" {...ink} />
    <rect x={-10} y={-10} width={20} height={20} rx={2.5} {...body} />
    <circle cx={0} cy={0} r={5.5} fill={GREEN} />
    <circle cx={0} cy={0} r={5.5} {...ink} strokeWidth={0.9} />
  </>
);

export const StripIcon = () => (
  <>
    <rect x={-22} y={-6} width={44} height={12} rx={2} {...body} />
    {[RED, '#ffd23f', GREEN, BLUE, '#c77dff'].map((color, i) => (
      <rect key={i} x={-19.5 + i * 8.2} y={-3} width={6} height={6} rx={1} fill={color} />
    ))}
  </>
);

/** One seven-segment digit showing "8", `w` wide and `h` tall, centred on (x, 0). */
const Digit = ({ x, w, h, t }: { x: number; w: number; h: number; t: number }) => (
  <path
    d={`M${x - w / 2 + t} ${-h / 2}H${x + w / 2 - t}M${x - w / 2 + t} 0H${x + w / 2 - t}M${x - w / 2 + t} ${h / 2}H${x + w / 2 - t}M${x - w / 2} ${-h / 2 + t}V${-t}M${x + w / 2} ${-h / 2 + t}V${-t}M${x - w / 2} ${t}V${h / 2 - t}M${x + w / 2} ${t}V${h / 2 - t}`}
    fill="none"
    stroke={RED}
    strokeWidth={t * 1.5}
    strokeLinecap="round"
  />
);

export const SevenSegIcon = () => (
  <>
    <rect x={-10} y={-14} width={20} height={28} rx={2.5} {...body} />
    <Digit x={0} w={9} h={18} t={1.5} />
  </>
);

export const SevenSeg4Icon = () => (
  <>
    <rect x={-22} y={-10} width={44} height={20} rx={2.5} {...body} />
    {[-15, -5, 5, 15].map((x) => (
      <Digit key={x} x={x} w={5} h={11} t={1} />
    ))}
  </>
);

export const LcdIcon = () => (
  <>
    <rect x={-22} y={-12} width={44} height={24} rx={2.5} {...body} />
    <rect x={-18.5} y={-8} width={37} height={16} rx={1.5} fill="#9acd32" opacity={0.85} />
    {[-4.2, 0.8].map((y) => [0, 1, 2, 3, 4, 5, 6].map((i) => <rect key={`${y}${i}`} x={-16.5 + i * 4.8} y={y} width={3.4} height={3.6} fill="#1f3a12" opacity={y < 0 || i < 4 ? 0.85 : 0.2} />))}
  </>
);

export const ServoIcon = () => (
  <>
    <rect x={-17} y={-9} width={30} height={20} rx={2.5} {...body} />
    <path d="M-21 1H-17M13 1H17" {...ink} />
    <circle cx={5} cy={1} r={5.5} {...ink} strokeWidth={1} />
    <path d="M5 1L15 -11" stroke={GREEN} strokeWidth={3.4} strokeLinecap="round" />
    <circle cx={5} cy={1} r={1.5} fill="var(--ink)" />
  </>
);

/** Relay: coil on the left, one or two changeover contacts on the right. */
const RelayIcon = ({ poles }: { poles: 1 | 2 }) => (
  <>
    <rect x={-20} y={-13} width={40} height={26} rx={2.5} {...body} />
    <rect x={-15} y={-6} width={8} height={12} {...ink} strokeWidth={1.1} />
    <path d="M-11 -13V-6M-11 6V13M-15 3L-7 -3" {...ink} strokeWidth={1.1} />
    <path d="M-5 0H1" {...ink} strokeWidth={1} strokeDasharray="1.5 1.5" />
    {(poles === 2 ? [-6, 6] : [0]).map((y) => (
      <g key={y}>
        <path d={`M3 ${y}L13 ${y - 3.5}`} {...ink} strokeWidth={1.2} />
        <circle cx={3} cy={y} r={1.3} fill="var(--ink)" />
        <circle cx={14.5} cy={y - 3.5} r={1.3} fill="var(--ink)" />
        <circle cx={14.5} cy={y + 3} r={1.3} fill="var(--ink)" opacity={0.5} />
      </g>
    ))}
  </>
);
export const RelaySpdtIcon = () => <RelayIcon poles={1} />;
export const RelayDpdtIcon = () => <RelayIcon poles={2} />;

/** One LED-to-phototransistor pair, `s` scaling it, centred on (0, y). */
const Coupler = ({ y, s }: { y: number; s: number }) => (
  <g transform={`translate(0 ${y}) scale(${s})`}>
    <path d="M-9 -5V5M-13 -3.5H-5L-9 3.5ZM-13 3.5H-5" {...ink} strokeWidth={1.1 / s} />
    <path d="M-3 -1.5L2 -1.5M0.3 -3.2L2 -1.5L0.3 0.2M-3 2.5L2 2.5M0.3 0.8L2 2.5L0.3 4.2" {...ink} strokeWidth={0.9 / s} />
    <path d="M6 -4.5V4.5M6 -1.5L11 -5M6 1.5L11 5" {...ink} strokeWidth={1.1 / s} />
  </g>
);

export const Opto4Icon = () => (
  <>
    <rect x={-17} y={-14} width={34} height={28} rx={2.5} {...body} />
    <path d="M-22 -9H-17M-22 -3H-17M-22 3H-17M-22 9H-17M17 -9H22M17 -3H22M17 3H22M17 9H22" {...ink} strokeWidth={1.1} />
    <Coupler y={-6.5} s={0.85} />
    <Coupler y={6.5} s={0.85} />
  </>
);

export const RegulatorIcon = () => (
  <>
    <path d="M-22 -3H-13M13 -3H22M0 7V14" {...ink} />
    <rect x={-13} y={-11} width={26} height={18} rx={2.5} {...body} />
    {/* a rough input becoming a flat output */}
    <path d="M-9.5 -1L-7 -5L-4.5 0L-2 -4.5L0 -2H9.5" {...ink} stroke={GREEN} strokeWidth={1.3} />
  </>
);
