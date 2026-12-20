/** @type {import('tailwindcss').Config} */
export default {
  content: ['./addon/content/*.{html,xhtml,js}', './src/modules/**/*.ts', './src/utils/icons.ts', './src/ui/**/*.{svelte,ts}'],
  theme: {
    container: {
      center: true,
    },
  },
  plugins: [],
};
