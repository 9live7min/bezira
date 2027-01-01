/**
 * Safe recursive-descent arithmetic expression evaluator.
 * Supports +, -, *, /, unary +/-, parentheses (), and optional trailing "px".
 * Never uses eval() or new Function().
 */
export function evalMathExpr(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let input = raw.trim();
  if (input.length === 0) return null;

  // Allow common trailing CSS pixel suffix like "100+24*2px" or "120 px"
  input = input.replace(/px$/i, '').trim();
  if (input.length === 0) return null;

  let pos = 0;

  const skipWs = (): void => {
    while (pos < input.length && /\s/.test(input[pos]!)) {
      pos += 1;
    }
  };

  const parseNumber = (): number | null => {
    skipWs();
    const slice = input.slice(pos);
    const match = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(slice);
    if (!match) return null;
    pos += match[0].length;
    const val = Number(match[0]);
    return Number.isFinite(val) ? val : null;
  };

  const parseFactor = (): number | null => {
    skipWs();
    if (pos >= input.length) return null;

    const ch = input[pos]!;
    if (ch === '+') {
      pos += 1;
      return parseFactor();
    }
    if (ch === '-') {
      pos += 1;
      const inner = parseFactor();
      return inner === null ? null : -inner;
    }
    if (ch === '(') {
      pos += 1;
      const inner = parseExpr();
      if (inner === null) return null;
      skipWs();
      if (input[pos] !== ')') return null;
      pos += 1;
      return inner;
    }
    return parseNumber();
  };

  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;

    while (true) {
      skipWs();
      const op = input[pos];
      if (op !== '*' && op !== '/') break;
      pos += 1;
      const right = parseFactor();
      if (right === null) return null;
      if (op === '*') {
        left *= right;
      } else {
        if (right === 0) return null;
        left /= right;
      }
      if (!Number.isFinite(left)) return null;
    }
    return left;
  };

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;

    while (true) {
      skipWs();
      const op = input[pos];
      if (op !== '+' && op !== '-') break;
      pos += 1;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  };

  const result = parseExpr();
  if (result === null || !Number.isFinite(result)) return null;
  skipWs();
  if (pos !== input.length) return null;

  return Object.is(result, -0) ? 0 : result;
}
