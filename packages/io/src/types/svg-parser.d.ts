declare module 'svg-parser' {
  export interface SvgParserTextNode {
    type: 'text';
    value: string;
  }

  export interface SvgParserElementNode {
    type: 'element';
    tagName: string;
    properties: Record<string, string | number | boolean>;
    children: Array<SvgParserElementNode | SvgParserTextNode | string>;
    metadata?: string;
  }

  export interface SvgParserRootNode {
    type: 'root';
    children: Array<SvgParserElementNode | SvgParserTextNode>;
  }

  export function parse(source: string): SvgParserRootNode;
}
