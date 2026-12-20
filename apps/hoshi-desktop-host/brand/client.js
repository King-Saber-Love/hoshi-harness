/** Hoshi occupants for the sidebar brand seats and the blank-home hero. */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/hoshi-brand-client',
  factory(require) {
    const { createElement } = require('react')
    const LOCALE = 'hoshiBrand'
    const STAR_PATH = 'M13 0C15.5 9.5 20.5 14.5 30 17C20.5 19.5 15.5 24.5 13 34C10.5 24.5 5.5 19.5 -4 17C5.5 14.5 10.5 9.5 13 0Z'
    const INK = 'var(--dsw-alias-label-primary, currentColor)'
    const ACCENT = '#6b83f2'

    function StarMark({ size }) {
      return createElement('svg', {
        width: size,
        height: size,
        viewBox: '-5 -1 36 36',
        fill: 'none',
        'aria-hidden': true,
      },
        createElement('path', { d: STAR_PATH, fill: INK }),
        createElement('circle', { cx: 27, cy: 4, r: 3.5, fill: ACCENT }),
      )
    }

    function BrandName({ t }) {
      return createElement('span', {
        style: { display: 'inline-flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' },
      },
        createElement('span', {
          style: { fontSize: '16px', fontWeight: 600, letterSpacing: '-0.5px', lineHeight: '24px' },
        }, t('brand.name')),
        createElement('span', {
          style: {
            fontSize: '10px', fontWeight: 700, letterSpacing: '0.6px', lineHeight: '18px',
            height: '18px', padding: '0 7px', borderRadius: '4px',
            background: 'var(--dsw-alias-label-primary)',
            color: 'var(--dsw-alias-label-primary-inverted)',
          },
        }, t('brand.badge')),
      )
    }

    function HeroHeadline({ t }) {
      return createElement('span', null, t('hero.headline'))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(LOCALE, {
          en: { 'brand.name': 'hoshi', 'brand.badge': 'HARNESS', 'hero.headline': 'Follow the star' },
          zh: { 'brand.name': 'hoshi', 'brand.badge': 'HARNESS', 'hero.headline': '向星光出发' },
        }))
        // Single slots keep the lowest-priority registration; -10 shadows the shipped brand at zero.
        ctx.slots.inject('sidebar.brand.mark', () =>
          ctx.slots.inject('sidebar.brand.name', function* () {
            yield ctx.slots.register({ name: 'sidebar.brand.mark', priority: -10 }, StarMark)
            yield ctx.slots.register({ name: 'sidebar.brand.name', priority: -10, locale: LOCALE }, BrandName)
          }))
        ctx.slots.inject('conversation.hero.brand.mark', () =>
          ctx.slots.register({ name: 'conversation.hero.brand.mark' }, StarMark))
        // Lowest order is the outermost hoc layer, so omitting children replaces every inner headline.
        ctx.slots.inject('conversation.hero.headline', () =>
          ctx.slots.register({
            name: 'conversation.hero.headline', id: 'hoshi-headline', order: -100, locale: LOCALE,
          }, HeroHeadline))
      },
    }
  },
})
