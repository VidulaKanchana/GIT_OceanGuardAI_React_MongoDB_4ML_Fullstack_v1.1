import React from "react";

export default function OceanGuardLogo({ size = 44 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      style={{ display: "block", flexShrink: 0 }}
    >
      {/* Top beacon / compass star */}
      <path d="M32 3L34.4 10.5H29.6L32 3Z" fill="#7dd3fc" />
      <path d="M22.5 7.2L27.5 12L25.1 13.7L22.5 7.2Z" fill="#38bdf8" />
      <path d="M41.5 7.2L38.9 13.7L36.5 12L41.5 7.2Z" fill="#38bdf8" />
      <path d="M18 14L24.5 15.2L23.5 17.5L18 14Z" fill="#7dd3fc" />
      <path d="M46 14L40.5 17.5L39.5 15.2L46 14Z" fill="#7dd3fc" />
      <circle cx="32" cy="14" r="3.2" fill="#e0f2fe" />
      <circle cx="32" cy="14" r="1.5" fill="#0ea5e9" />

      {/* Outer Shield */}
      <path
        d="M32 18L11 24.5V37.5C11 48.2 19.6 56.8 32 61C44.4 56.8 53 48.2 53 37.5V24.5L32 18Z"
        fill="#083d70"
        stroke="#0ea5e9"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      {/* Left/Right dual-tone inner shield */}
      <path
        d="M32 21.2L14.5 26.6V37.2C14.5 46.1 21.8 53.5 32 57.2V21.2Z"
        fill="#0b5da6"
      />
      <path
        d="M32 21.2L49.5 26.6V37.2C49.5 46.1 42.2 53.5 32 57.2V21.2Z"
        fill="#0e7490"
      />

      {/* Curling Ocean Wave inside Shield */}
      <path
        d="M17.5 41.5C18.5 31.8 26.2 26.2 35.2 27.6C40.5 28.4 43.2 32.8 41.2 36.8C39.6 39.8 35.6 40.4 33.4 38.2C32 36.8 32.2 34.4 33.8 33.4C28.8 32.2 23.8 35.8 23 42.2C22.4 46.8 26.2 50.8 32 52.8C38.6 51.2 44.6 46.6 46.8 40.2C43.2 43.8 38.2 45.8 33 45.4C28.8 45.1 26.5 43.2 26.2 40.6C25.9 43.6 29.5 46.8 34.6 46.8C39.2 46.8 43.2 44.8 45.8 41.8C42.5 48.2 36.5 52.8 32 54.5C24.5 51.8 18.8 47.2 17.5 41.5Z"
        fill="#e0f2fe"
      />
      <path
        d="M19.5 41.5C20.6 33.8 26.8 29.2 34.2 29.8C37.8 30.1 40.2 32.6 39.2 35.4C37.8 34 35.8 33.2 33.6 33.2C27.2 33.2 22.4 37.8 22.2 43.8C20.5 43.2 19.8 42.4 19.5 41.5Z"
        fill="#67e8f9"
      />
    </svg>
  );
}
