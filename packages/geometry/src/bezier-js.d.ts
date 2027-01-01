declare module 'bezier-js' {
  export interface BezierPoint {
    x: number;
    y: number;
    z?: number;
    t?: number;
    d?: number;
  }

  export interface BezierBBoxDim {
    min: number;
    mid: number;
    max: number;
    size: number;
  }

  export interface BezierBBox {
    x: BezierBBoxDim;
    y: BezierBBoxDim;
    z?: BezierBBoxDim;
  }

  export interface BezierExtrema {
    x: number[];
    y: number[];
    z?: number[];
    values: number[];
  }

  export interface BezierSplitResult {
    left: Bezier;
    right: Bezier;
    span: BezierPoint[];
  }

  export class Bezier {
    readonly points: BezierPoint[];
    readonly order: number;
    readonly dims: string[];
    readonly clockwise: boolean;

    constructor(points: BezierPoint[]);
    constructor(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      x3: number,
      y3: number
    );
    constructor(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      x3: number,
      y3: number,
      x4: number,
      y4: number
    );
    constructor(p1: BezierPoint, p2: BezierPoint, p3: BezierPoint);
    constructor(
      p1: BezierPoint,
      p2: BezierPoint,
      p3: BezierPoint,
      p4: BezierPoint
    );

    bbox(): BezierBBox;
    extrema(): BezierExtrema;
    get(t: number): BezierPoint;
    compute(t: number): BezierPoint;
    derivative(t: number): BezierPoint;
    dderivative(t: number): BezierPoint;
    normal(t: number): BezierPoint;
    length(): number;
    getLUT(steps?: number): BezierPoint[];
    project(point: BezierPoint): BezierPoint & { t: number; d: number };
    split(t1: number): BezierSplitResult;
    split(t1: number, t2: number): Bezier;
    toSVG(): string | false;
    intersects(
      curve?: Bezier | { p1: BezierPoint; p2: BezierPoint },
      curveIntersectionThreshold?: number
    ): string[] | number[];
    offset(t: number, d?: number): BezierPoint | Bezier[];
    reduce(): Bezier[];
  }
}
