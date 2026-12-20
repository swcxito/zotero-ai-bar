/** @type {import('tailwindcss').Config} */
export default {
  content: ['./addon/content/*.{html,xhtml,js}', './src/utils/icons.ts', './src/ui/**/*.{svelte,ts}'],
  theme: {
    container: {
      center: true,
    },
    extend: {
      colors: {
        skin: {
          page: 'var(--za-page, #ffffff)',
          surface: 'var(--za-surface, #ffffff)',
          raised: 'var(--za-raised, #f8fafc)',
          soft: 'var(--za-soft, #f1f5f9)',
          base: 'var(--za-text, #1e293b)',
          muted: 'var(--za-muted, #475569)',
          faint: 'var(--za-faint, #64748b)',
          line: 'var(--za-line, #e2e8f0)',
          control: 'var(--za-control-line, #666666)',
          accent: 'var(--za-accent, #e11d48)',
          'accent-hover': 'var(--za-accent-hover, #be123c)',
          'accent-ink': 'var(--za-accent-ink, #ffffff)',
          'accent-soft': 'var(--za-accent-soft, #ffe4e6)',
          'accent-soft-ink': 'var(--za-accent-soft-ink, #9f1239)',
          user: 'var(--za-user, #e11d48)',
          'user-ink': 'var(--za-user-ink, #ffffff)',
          code: 'var(--za-code, #18181b)',
          'code-ink': 'var(--za-code-ink, #f4f4f5)',
          success: 'var(--za-success, #166534)',
          warning: 'var(--za-warning, #b45309)',
          danger: 'var(--za-danger, #be123c)',
          'danger-ink': 'var(--za-danger-ink, #ffffff)',
          'danger-soft': 'var(--za-danger-soft, #ffe4e6)',
        },
      },
      borderRadius: {
        skin: 'var(--za-radius, 18px)',
        'skin-sm': 'var(--za-small-radius, 10px)',
      },
      boxShadow: {
        skin: 'var(--za-shadow, 0 18px 48px rgba(51, 65, 85, 0.12))',
        'skin-card': 'var(--za-card-shadow, 0 6px 20px rgba(51, 65, 85, 0.07))',
        'skin-control': 'var(--za-control-shadow, none)',
      },
      fontFamily: {
        skin: ['var(--za-font, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)'],
        'skin-title': ['var(--za-title-font, var(--za-font, sans-serif))'],
      },
    },
  },
  plugins: [],
};
