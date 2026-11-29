'use client';

import { useEffect, useState } from 'react';
import { ProductField, ProductInput } from './ui';

export function RangeNumberField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  error?: string;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  const parsed = Number(text);
  const valid =
    text.trim() !== '' && Number.isFinite(parsed) && parsed >= props.min && parsed <= props.max;
  const sliderValue = Number.isFinite(parsed)
    ? Math.min(props.max, Math.max(props.min, parsed))
    : props.min;

  useEffect(() => {
    setText(String(props.value));
  }, [props.value]);

  return (
    <ProductField label={props.label}>
      <div className="kb2-range-number-field">
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={props.step}
          value={sliderValue}
          aria-label={`${props.label}滑块`}
          onChange={(event) => {
            const next = Number(event.target.value);
            setText(String(next));
            props.onChange(next);
          }}
        />
        <ProductInput
          type="number"
          min={props.min}
          max={props.max}
          step={props.step}
          value={text}
          aria-label={props.label}
          aria-invalid={!valid}
          onChange={(event) => {
            const nextText = event.target.value;
            setText(nextText);
            const next = Number(nextText);
            if (nextText.trim() !== '' && Number.isFinite(next)) props.onChange(next);
          }}
        />
        <span>
          {props.min}–{props.max}
        </span>
      </div>
      {!valid || props.error ? (
        <span className="kb2-field-error" role="alert">
          {props.error ?? `${props.label}必须在 ${props.min} 到 ${props.max} 之间。`}
        </span>
      ) : null}
    </ProductField>
  );
}
