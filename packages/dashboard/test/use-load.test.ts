// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { REFRESH_MS, useLoad } from '../src/use-load'

afterEach(() => { vi.useRealTimers() })

const flush = async () => { for (let i = 0; i < 5; i++) await nextTick() }

test('a kept page shows its data at once on return, then refreshes without a loading state', async () => {
  vi.useFakeTimers()
  let n = 0
  let page: ReturnType<typeof useLoad<number>> | null = null
  const Page = defineComponent({ name: 'Page', setup() { page = useLoad(async () => ++n); return () => h('p', String(page!.data.value)) } })
  const Other = defineComponent({ name: 'Other', setup: () => () => h('p', 'other') })
  const show = ref<'page' | 'other'>('page')
  const wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, [show.value === 'page' ? h(Page) : h(Other)]) }))
  await flush()
  expect(n).toBe(1)
  expect(wrapper.text()).toBe('1')

  show.value = 'other'
  await flush()
  show.value = 'page'
  await flush()
  // The kept page came back: no second mount, one background refresh, and no loading flash.
  expect(n).toBe(2)
  expect(page!.loading.value).toBe(false)
  expect(wrapper.text()).toBe('2')

  // While on screen, it refreshes on its own.
  vi.advanceTimersByTime(REFRESH_MS)
  await flush()
  expect(n).toBe(3)

  // Off screen, it does not.
  show.value = 'other'
  await flush()
  vi.advanceTimersByTime(REFRESH_MS * 3)
  await flush()
  expect(n).toBe(3)
})
