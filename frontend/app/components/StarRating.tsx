"use client";

import { useState } from "react";

type StarRatingProps = {
  value: number;
  onChange?: (value: number) => void;
  onHover?: (value: number) => void;
  size?: "sm" | "md";
};

export default function StarRating({
  value,
  onChange,
  onHover,
  size = "md",
}: StarRatingProps) {
  const [hover, setHover] = useState(0);
  const interactive = typeof onChange === "function";
  const shown = hover || value;
  const icon = size === "sm" ? "w-4 h-4" : "w-7 h-7";

  return (
    <div
      className="flex items-center gap-1"
      onMouseLeave={() => {
        setHover(0);
        onHover?.(0);
      }}
    >
      {[1, 2, 3, 4, 5].map((n) => {
        const active = n <= shown;
        const star = (
          <svg
            viewBox="0 0 24 24"
            className={`${icon} transition ${active ? "text-brand" : "text-zinc-600"}`}
            fill={active ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <path d="M12 3.4 14.6 9l6 .5-4.6 3.9 1.4 5.8L12 16.6 6.6 19.2 8 13.4 3.4 9.5l6-.5L12 3.4Z" />
          </svg>
        );
        if (!interactive) return <span key={n}>{star}</span>;
        return (
          <button
            key={n}
            type="button"
            aria-label={`${n}`}
            onMouseEnter={() => {
              setHover(n);
              onHover?.(n);
            }}
            onClick={() => onChange(n)}
            className="rounded-md p-0.5 hover:scale-105 transition"
          >
            {star}
          </button>
        );
      })}
    </div>
  );
}