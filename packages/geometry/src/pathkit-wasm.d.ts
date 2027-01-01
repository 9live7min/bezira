declare module 'pathkit-wasm' {
  export interface PathKitConfig {
    locateFile?: (file: string, prefix?: string) => string;
    wasmBinary?: ArrayBuffer | Uint8Array;
  }

  export interface SkRect {
    fLeft: number;
    fTop: number;
    fRight: number;
    fBottom: number;
  }

  export interface PathOpEnum {
    readonly DIFFERENCE: unknown;
    readonly INTERSECT: unknown;
    readonly UNION: unknown;
    readonly XOR: unknown;
    readonly REVERSE_DIFFERENCE: unknown;
  }

  export interface FillTypeEnum {
    readonly WINDING: unknown;
    readonly EVENODD: unknown;
    readonly INVERSE_WINDING: unknown;
    readonly INVERSE_EVENODD: unknown;
  }

  export interface StrokeCapEnum {
    readonly BUTT: unknown;
    readonly ROUND: unknown;
    readonly SQUARE: unknown;
  }

  export interface StrokeJoinEnum {
    readonly MITER: unknown;
    readonly ROUND: unknown;
    readonly BEVEL: unknown;
  }

  export interface StrokeOpts {
    width?: number;
    miter_limit?: number;
    cap?: unknown;
    join?: unknown;
  }

  export type PathCommand = number[];

  export interface SkPath {
    setFillType(fillType: unknown): void;
    getFillType(): unknown;
    getFillTypeString(): string;
    getBounds(): SkRect;
    computeTightBounds(): SkRect;
    equals(other: SkPath): boolean;
    copy(): SkPath;
    toCmds(): PathCommand[];
    toPath2D(): unknown;
    toCanvas(ctx: unknown): void;
    toSVGString(): string;
    addPath(other: SkPath, ...args: number[]): SkPath;
    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      ccw?: boolean
    ): SkPath;
    arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): SkPath;
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number
    ): SkPath;
    close(): SkPath;
    closePath(): SkPath;
    conicTo(x1: number, y1: number, x2: number, y2: number, w: number): SkPath;
    cubicTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number
    ): SkPath;
    dash(on: number, off: number, phase: number): SkPath | null;
    ellipse(
      x: number,
      y: number,
      radiusX: number,
      radiusY: number,
      rotation: number,
      startAngle: number,
      endAngle: number,
      ccw?: boolean
    ): SkPath;
    lineTo(x: number, y: number): SkPath;
    moveTo(x: number, y: number): SkPath;
    op(other: SkPath, pathOp: unknown): SkPath | null;
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): SkPath;
    quadTo(cpx: number, cpy: number, x: number, y: number): SkPath;
    rect(x: number, y: number, w: number, h: number): SkPath;
    simplify(): SkPath | null;
    stroke(opts?: StrokeOpts): SkPath | null;
    transform(...args: number[]): SkPath;
    trim(startT: number, stopT: number, isComplement?: boolean): SkPath | null;
    delete(): void;
    deleteLater(): SkPath;
    isDeleted(): boolean;
    clone(): SkPath;
  }

  export interface SkOpBuilder {
    add(path: SkPath, pathOp: unknown): void;
    resolve(): SkPath | null;
    delete(): void;
  }

  export interface PathKit {
    readonly SkPath: new () => SkPath;
    readonly SkOpBuilder: new () => SkOpBuilder;
    readonly PathOp: PathOpEnum;
    readonly FillType: FillTypeEnum;
    readonly StrokeCap: StrokeCapEnum;
    readonly StrokeJoin: StrokeJoinEnum;
    readonly MOVE_VERB: number;
    readonly LINE_VERB: number;
    readonly QUAD_VERB: number;
    readonly CONIC_VERB: number;
    readonly CUBIC_VERB: number;
    readonly CLOSE_VERB: number;
    NewPath(): SkPath;
    FromSVGString(d: string): SkPath;
    FromCmds(cmds: PathCommand[]): SkPath;
    MakeFromOp(first: SkPath, second: SkPath, op: unknown): SkPath | null;
    LTRBRect(left: number, top: number, right: number, bottom: number): SkRect;
  }

  export default function PathKitInit(config?: PathKitConfig): Promise<PathKit>;
}
