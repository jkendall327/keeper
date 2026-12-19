import names from '../keeper-symbols.json';

const bundled = new Set(names);

interface IconProps {
  name: string;
  size?: number;
  className?: string;
}

export function Icon({ name, size, className }: IconProps) {
  return (
    <span
      className={`material-symbols-outlined${className != null ? ` ${className}` : ''}`}
      data-bundled={bundled.has(name)}
      style={size != null ? { fontSize: size } : undefined}
      aria-hidden="true"
    >
      {name}
    </span>
  );
}
