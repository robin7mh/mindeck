import { createRef, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Search, Send } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { useOverlays } from '@/lib/overlay'

describe('Button', () => {
  it('is a button that clicks, with an icon; a variant and size of its own', () => {
    const click = vi.fn()
    const ref = createRef<HTMLButtonElement>()
    render(
      <Button ref={ref} variant="primary" icon={Send} onClick={click}>
        Send
      </Button>
    )
    const button = screen.getByRole('button', { name: 'Send' })
    expect(ref.current).toBe(button)
    expect(button).toHaveAttribute('type', 'button')
    expect(button.className).toContain('ui-button-primary')
    expect(button.className).toContain('h-9')
    expect(button.querySelector('svg')).not.toBeNull()
    fireEvent.click(button)
    expect(click).toHaveBeenCalledOnce()
  })

  it('takes no clicks while loading or disabled; loading shows a spinner and says it is busy', () => {
    const click = vi.fn()
    const { rerender } = render(
      <Button size="sm" loading icon={Send} onClick={click}>
        Save
      </Button>
    )
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('.animate-spin')).not.toBeNull()
    expect(button.className).toContain('h-7')
    rerender(
      <Button variant="danger" disabled onClick={click}>
        Save
      </Button>
    )
    expect(button).toBeDisabled()
    expect(button).not.toHaveAttribute('aria-busy')
    expect(button.querySelector('svg')).toBeNull()
    rerender(
      <Button variant="ghost" type="submit">
        Save
      </Button>
    )
    expect(button).toHaveAttribute('type', 'submit')
    expect(button).toBeEnabled()
  })
})

describe('Input', () => {
  it('types, with an icon at the start and something at the end', () => {
    const ref = createRef<HTMLInputElement>()
    const change = vi.fn()
    render(<Input ref={ref} icon={Search} aria-label="Search" placeholder="Search …" trailing={<kbd>⌘K</kbd>} onChange={change} className="w-60" />)
    const field = screen.getByRole('textbox', { name: 'Search' })
    expect(ref.current).toBe(field)
    fireEvent.change(field, { target: { value: 'notes' } })
    expect(change).toHaveBeenCalledOnce()
    const frame = field.parentElement!
    expect(frame.className).toContain('w-60')
    expect(frame.querySelector('svg')).not.toBeNull()
    expect(screen.getByText('⌘K')).toBeInTheDocument()
    expect(field).not.toHaveAttribute('aria-invalid')
    expect(frame).not.toHaveAttribute('data-invalid')
  })

  it('says when its value is wrong, when it is working, and when it is off', () => {
    const { rerender } = render(<Input aria-label="Name" invalid loading />)
    const field = screen.getByRole('textbox', { name: 'Name' })
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAttribute('aria-busy', 'true')
    expect(field.parentElement).toHaveAttribute('data-invalid')
    expect(field.parentElement!.querySelector('.animate-spin')).not.toBeNull()
    rerender(<Input aria-label="Name" disabled />)
    expect(field).toBeDisabled()
    expect(field.parentElement).toHaveAttribute('data-disabled')
    expect(field).not.toHaveAttribute('aria-busy')
  })
})

describe('Modal', () => {
  function Harness({ withControls = true, closeOnScrim }: { withControls?: boolean; closeOnScrim?: boolean }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <Modal open={open} onClose={() => setOpen(false)} labelledBy="title" closeOnScrim={closeOnScrim}>
          <h2 id="title">Rename</h2>
          {withControls && (
            <>
              <input aria-label="New name" />
              <button type="button">Cancel</button>
              <button type="button">Rename it</button>
            </>
          )}
        </Modal>
      </>
    )
  }

  it('opens over the page with focus on its first control, keeps Tab inside, closes with Esc and gives focus back', () => {
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Rename' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog.parentElement!.parentElement).toBe(document.body) // a portal: no pane frames it
    expect(useOverlays.getState().count).toBe(1)
    const field = screen.getByRole('textbox', { name: 'New name' })
    const last = screen.getByRole('button', { name: 'Rename it' })
    expect(field).toHaveFocus()

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(field).toHaveFocus()
    // In between, Tab moves on by itself; other keys pass.
    screen.getByRole('button', { name: 'Cancel' }).focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    fireEvent.keyDown(dialog, { key: 'a' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useOverlays.getState().count).toBe(0)
    expect(opener).toHaveFocus()
  })

  it('closes on a click beside it only when asked to, never on one inside; without controls the panel itself holds the focus', () => {
    const { unmount } = render(<Harness withControls={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    let dialog = screen.getByRole('dialog', { name: 'Rename' })
    expect(dialog).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(dialog).toHaveFocus()
    fireEvent.mouseDown(dialog.parentElement!) // a form's dialog: a stray click keeps it
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    unmount()

    render(<Harness withControls={false} closeOnScrim />)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    dialog = screen.getByRole('dialog', { name: 'Rename' })
    fireEvent.mouseDown(dialog)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.mouseDown(dialog.parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('focuses the control marked data-autofocus first', () => {
    render(
      <Modal open onClose={vi.fn()} label="Pick">
        <button type="button">Close</button>
        <input aria-label="Path" data-autofocus />
      </Modal>
    )
    expect(screen.getByRole('textbox', { name: 'Path' })).toHaveFocus()
  })
})
