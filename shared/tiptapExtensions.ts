import { mergeAttributes, Node, type Extensions } from '@tiptap/core';
import { TableKit } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    calloutBox: {
      toggleCalloutBox: () => ReturnType;
    };
  }
}

export const CalloutBox = Node.create({
  name: 'calloutBox',
  group: 'block',
  content: 'block+',
  defining: true,

  parseHTML() {
    return [
      { tag: 'div[data-type="callout-box"]' },
      { tag: 'aside' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'callout-box',
        class: 'ajaia-box',
      }),
      0,
    ];
  },

  addCommands() {
    return {
      toggleCalloutBox:
        () =>
        ({ commands }) => {
          return commands.toggleWrap(this.name);
        },
    };
  },
});

export function buildBaseExtensions(options?: { resizableTables?: boolean }): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: false,
        autolink: true,
        HTMLAttributes: {
          rel: 'noopener noreferrer nofollow',
          target: '_blank',
        },
      },
      underline: {},
    }),
    TableKit.configure({
      table: {
        resizable: Boolean(options?.resizableTables),
      },
    }),
    CalloutBox,
  ];
}
