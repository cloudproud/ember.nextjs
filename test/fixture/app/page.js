import { traceAction } from '@cloudproud/ember-nextjs/action'

export default function Page() {
  async function save(form) {
    'use server'
    await traceAction('save', async () => {
      await fetch(process.env.INVENTORY_URL, { method: 'POST', body: form.get('order') })
    })
  }
  return <form action={save}><input name="order" /><button>Save</button></form>
}
