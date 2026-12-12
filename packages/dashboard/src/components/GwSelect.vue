<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'
import { t } from '../i18n'

// The dropdown for every choice in the dashboard. No native <select> anywhere.
// It follows the "select-only combobox" pattern: focus stays on the button, the list shows the
// active option. Keys: ArrowDown/ArrowUp open and move, Home/End jump, Enter or Space picks,
// Escape closes without picking, Tab closes, a letter jumps to the next option starting with it.
//   <GwField label="Provider" v-slot="{ id, describedBy }">
//     <GwSelect :id="id" v-model="provider" :options="options" :aria-describedby="describedBy" />
//   </GwField>

export interface GwOption { value: string; label: string; hint?: string; disabled?: boolean }

const props = withDefaults(defineProps<{
  modelValue: string | null
  options: GwOption[]
  placeholder?: string
  disabled?: boolean
  /** Set by GwField, so the field's label names this control. */
  id?: string
  /** 'field': a bordered box, for a form (the default). 'pill': a dashed mono pill, for a filter bar. */
  variant?: 'field' | 'pill'
}>(), { placeholder: 'Choose', disabled: false, id: undefined, variant: 'field' })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
// aria-describedby and other attributes go on the button, which holds focus.
defineOptions({ inheritAttrs: false })

const uid = useId()
const buttonId = computed(() => props.id ?? `${uid}-button`)
const listId = `${uid}-list`
const optionId = (i: number) => `${uid}-option-${i}`

const open = ref(false)
const active = ref(-1)
const root = ref<HTMLElement | null>(null)
const list = ref<HTMLElement | null>(null)

const selectedIndex = computed(() => props.options.findIndex((o) => o.value === props.modelValue))
const selected = computed(() => props.options[selectedIndex.value] ?? null)

function enabledFrom(start: number, step: 1 | -1): number {
  const n = props.options.length
  for (let i = start; i >= 0 && i < n; i += step) if (!props.options[i]!.disabled) return i
  return -1
}

function scrollActive() {
  void nextTick(() => {
    const el = list.value?.querySelector<HTMLElement>(`#${CSS.escape(optionId(active.value))}`)
    el?.scrollIntoView?.({ block: 'nearest' })
  })
}

function show() {
  if (props.disabled || open.value) return
  open.value = true
  active.value = selectedIndex.value >= 0 ? selectedIndex.value : enabledFrom(0, 1)
  document.addEventListener('pointerdown', onOutside, true)
  scrollActive()
}

function hide() {
  open.value = false
  document.removeEventListener('pointerdown', onOutside, true)
}

function pick(i: number) {
  const o = props.options[i]
  if (!o || o.disabled) return
  emit('update:modelValue', o.value)
  hide()
}

function move(to: number) {
  if (to < 0) return
  active.value = to
  scrollActive()
}

let typed = ''
let typedAt = 0
function typeahead(ch: string) {
  const now = Date.now()
  typed = now - typedAt > 600 ? ch : typed + ch
  typedAt = now
  const n = props.options.length
  const start = typed.length === 1 ? active.value + 1 : active.value
  for (let k = 0; k < n; k++) {
    const i = (Math.max(start, 0) + k) % n
    const o = props.options[i]!
    if (!o.disabled && o.label.toLowerCase().startsWith(typed.toLowerCase())) { move(i); return }
  }
}

function onKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  if (!open.value) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show() }
    return
  }
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); move(enabledFrom(active.value + 1, 1)); break
    case 'ArrowUp': e.preventDefault(); move(enabledFrom(active.value - 1, -1)); break
    case 'Home': e.preventDefault(); move(enabledFrom(0, 1)); break
    case 'End': e.preventDefault(); move(enabledFrom(props.options.length - 1, -1)); break
    case 'Enter': case ' ': e.preventDefault(); pick(active.value); break
    // Stop here, so an Escape that closes this list does not also close the panel around it.
    case 'Escape': e.preventDefault(); e.stopPropagation(); hide(); break
    case 'Tab': hide(); break
    default:
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typeahead(e.key)
  }
}

function onToggle() {
  if (open.value) hide()
  else show()
}

function onOptionClick(i: number) {
  pick(i)
}

function onOptionHover(i: number) {
  if (!props.options[i]?.disabled) active.value = i
}

function onOutside(e: Event) {
  if (root.value && !root.value.contains(e.target as Node)) hide()
}

onBeforeUnmount(hide)
</script>

<template>
  <div ref="root" class="gw-select" :class="{ open }">
    <button
      v-bind="$attrs"
      :id="buttonId"
      type="button"
      class="trigger"
      :class="variant === 'pill' ? 'select-pill' : 'input'"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="listId"
      :aria-activedescendant="open && active >= 0 ? optionId(active) : undefined"
      :disabled="disabled"
      @click="onToggle"
      @keydown="onKeydown"
    >
      <span class="value" :class="{ placeholder: !selected }">{{ selected ? selected.label : t(placeholder) }}</span>
      <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
    </button>
    <ul :id="listId" ref="list" class="list" :class="{ open }" role="listbox" :aria-labelledby="buttonId" tabindex="-1">
      <li
        v-for="(o, i) in options"
        :id="optionId(i)"
        :key="o.value"
        role="option"
        :aria-selected="o.value === modelValue"
        :aria-disabled="o.disabled || undefined"
        :class="{ active: i === active }"
        @click="onOptionClick(i)"
        @pointermove="onOptionHover(i)"
      >
        <span class="label">{{ o.label }}</span>
        <span v-if="o.hint" class="hint">{{ o.hint }}</span>
        <svg v-if="o.value === modelValue" class="check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.gw-select { position: relative; min-width: 0; }
.trigger { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; text-align: left; cursor: pointer; }
.trigger:disabled { cursor: not-allowed; color: var(--muted); background: var(--raised); }
/* pill mode (filter bars): a dashed mono control sized to its own label, not the container */
.trigger.select-pill { width: auto; }
.value { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.value.placeholder { color: var(--faint); }
.chevron { width: 16px; height: 16px; flex: none; fill: none; stroke: var(--muted); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; transition: transform var(--t-ui) var(--ease-out); }
.trigger.select-pill .chevron { width: 12px; height: 12px; stroke: var(--faint); }
.open .chevron { transform: rotate(180deg); }
.list {
  position: absolute; z-index: 30; top: calc(100% + 4px); left: 0; right: 0; margin: 0; padding: 4px; list-style: none;
  max-height: 280px; overflow: auto; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-card); box-shadow: var(--shadow-float);
  /* kept mounted (no v-show/v-if) so this retargets as a plain CSS transition instead of a
     remounting keyframe: a second open mid-close just continues from the current scale/opacity.
     Exit is quicker than enter (reuses --t-press); visibility flips at the end of the exit only,
     so the list stays out of the tab order and hit-testing the instant it starts fading. */
  transform-origin: top;
  transform: scale(0.97);
  opacity: 0;
  visibility: hidden;
  transition: transform var(--t-press) var(--ease-out), opacity var(--t-press) var(--ease-out), visibility 0s var(--t-press);
}
.list.open {
  transform: scale(1);
  opacity: 1;
  visibility: visible;
  transition: transform 160ms var(--ease-out), opacity 160ms var(--ease-out), visibility 0s;
}
li { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 6px 8px; border-radius: var(--radius-control); cursor: pointer; }
li.active { background: var(--raised); }
li[aria-disabled="true"] { color: var(--faint); cursor: not-allowed; }
.label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hint { color: var(--muted); font-size: var(--fs-small); white-space: nowrap; }
.check { width: 14px; height: 14px; flex: none; fill: none; stroke: var(--text); stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
</style>
