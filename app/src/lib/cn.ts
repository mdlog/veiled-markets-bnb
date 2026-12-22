import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge must know the theme's own font sizes (tailwind.config.js fontSize). Without this it reads
// `text-body` as a colour and drops the colour class next to it.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'display-xl', 'display-lg', 'display-md', 'display-sm', 'title', 'heading', 'heading-lg', 'heading-md',
            'heading-sm', 'body-lg', 'body', 'body-sm', 'caption', 'tag', 'ledger', 'overline',
          ],
        },
      ],
    },
  },
})

/** Merges class names; a later Tailwind class wins over an earlier one of the same kind. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
