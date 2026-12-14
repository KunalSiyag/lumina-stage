import { useEffect, useRef } from 'react';

interface RangeInputProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  label: string;
  testId?: string;
  className?: string;
  onValueChange: (value: number) => void;
}

/**
 * Range slider that handles both React onChange and direct DOM `input` events dispatched after
 * mutating `el.value` (automated slider recipes bypass React's internal value tracker).
 */
export function RangeInput({
  value,
  min,
  max,
  step = 1,
  disabled,
  label,
  testId,
  className,
  onValueChange,
}: RangeInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  const callbackRef = useRef(onValueChange);
  const handledEventRef = useRef<Event | null>(null);

  useEffect(() => {
    callbackRef.current = onValueChange;
  }, [onValueChange]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const handleNativeInput = (event: Event) => {
      if (element.disabled) return;
      handledEventRef.current = event;
      const next = Number(element.value);
      if (Number.isFinite(next)) callbackRef.current(next);
    };
    element.addEventListener('input', handleNativeInput);
    return () => element.removeEventListener('input', handleNativeInput);
  }, []);

  return (
    <input
      ref={ref}
      type="range"
      className={className}
      aria-label={label}
      data-testid={testId}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={value}
      onChange={(event) => {
        if (handledEventRef.current === event.nativeEvent) return;
        const next = Number(event.target.value);
        if (Number.isFinite(next)) onValueChange(next);
      }}
    />
  );
}
