/** PINs anyone would try first: one or two or three digits over and over, or counting up or down. */
export function isEasyPin(pin: string): boolean {
  if ([1, 2, 3].some((size) => pin.slice(0, size).repeat(pin.length / size) === pin)) return true;
  const steps = new Set([...pin].slice(1).map((digit, i) => (Number(digit) - Number(pin[i]) + 10) % 10));
  return steps.size === 1 && (steps.has(1) || steps.has(9));
}
