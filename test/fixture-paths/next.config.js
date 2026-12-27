export default {
  basePath: '/shop',
  i18n: { locales: ['en', 'nl'], defaultLocale: 'en', localeDetection: false },
  rewrites: async () => [{ source: '/rewritten', destination: '/nowhere' }],
}
