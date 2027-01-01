import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export function registerVectorPrompts(server: McpServer): void {
  server.registerPrompt(
    'design-poster-workflow',
    {
      title: 'Design Poster Workflow',
      description:
        'Step-by-step workflow for designing an editable vector poster and inspecting rendered visual quality.',
      argsSchema: {
        topic: z.string().describe('Poster subject or title'),
        width: z.string().optional().describe('Artboard width in px (default 1080)'),
        height: z.string().optional().describe('Artboard height in px (default 1350)'),
      },
    },
    async ({ topic, width = '1080', height = '1350' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Design an editable vector poster for "${topic}" (${width}x${height}px).`,
              'Workflow:',
              '1. Call get_document_info to inspect existing pages and version.',
              `2. Create an artboard frame (${width}x${height}) using create_frame or use_design.`,
              '3. Build layered vector geometry, grid accents, and typographic hierarchy as distinct editable nodes (never embed a whole rasterized poster).',
              '4. Call capture_screenshot (target: "ARTBOARD") and inspect_visual_metrics to verify text contrast (>= 4.5 WCAG AA where applicable), coverage, and zero unintended overlaps.',
              '5. Refine layout or typography if visual metrics indicate clipping or low contrast.',
            ].join('\n'),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'ui-screen-autolayout',
    {
      title: 'UI Screen Auto Layout Workflow',
      description:
        'Workflow for building a structured UI screen with frames, spacing, and visual verification.',
      argsSchema: {
        screenName: z.string().describe('UI screen name (e.g. Dashboard, Settings)'),
        viewport: z.string().optional().describe('Target size e.g. 1440x900 or 390x844'),
      },
    },
    async ({ screenName, viewport = '1440x900' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Create a clean, structured UI screen named "${screenName}" at ${viewport}.`,
              '1. Use use_design for repetitive cards, navigation items, or grid rows in a single atomic transaction.',
              '2. Keep clear naming conventions (Header, Sidebar, Card/Item) so query_nodes can inspect subtrees incrementally.',
              '3. Capture an artboard screenshot via capture_screenshot and check inspect_visual_metrics for overlaps and readable text contrast.',
            ].join('\n'),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'procedural-pattern-gen',
    {
      title: 'Procedural Pattern Generation Workflow',
      description:
        'Workflow for generating, exploring, texturing, and materializing procedural vector patterns or Node Graphs.',
      argsSchema: {
        style: z
          .string()
          .describe('Pattern style (e.g. voronoi, flowField, moire, phyllotaxis, Radial Kinetic Ring)'),
        size: z.string().optional().describe('Artboard/layer size e.g. 800x800'),
        palette: z.string().optional().describe('Optional color palette hint'),
      },
    },
    async ({ style, size = '800x800', palette = 'editorial high-contrast' }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Generate a procedural vector pattern in style "${style}" (${size}, palette: ${palette}).`,
              'Workflow:',
              '1. Call list_generators to inspect available geometry/gradient/flow generators, node graph templates, and print textures.',
              '2. Create a PROCEDURAL layer via create_procedural_layer or a NODE_GRAPH via create_node_graph (or use run_exploration_batch to sweep seed/params and insertIndex a chosen variation).',
              '3. Optionally apply subtle analog finishing with set_print_textures (paper, halftone, filmGrain).',
              '4. Call capture_screenshot to inspect visual density, contrast, and framing.',
              '5. Optionally call convert_procedural_to_paths when ready to hand off editable vector paths.',
            ].join('\n'),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'visual-critique-iterate',
    {
      title: 'Visual Critique & Iterate',
      description:
        'Inspect the current artboard screenshot and objective visual metrics, then apply targeted refinements.',
      argsSchema: {
        nodeId: z.string().optional().describe('Optional target artboard or node ID'),
      },
    },
    async ({ nodeId }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              nodeId
                ? `Inspect node/artboard "${nodeId}" using capture_screenshot and inspect_visual_metrics.`
                : 'Inspect the active artboard using capture_screenshot and inspect_visual_metrics.',
              'Check:',
              '- pixelCoverageRatio and nonEmptyPixelRatio',
              '- overlappingSiblingsCount and clippedChildrenCount',
              '- minTextContrastRatio and WCAG levels in textReadabilityContrast',
              'Use get_document_version and update_nodes / use_design with baseVersion for safe concurrent edits.',
            ].join('\n'),
          },
        },
      ],
    })
  );
}
