import { useLayoutEffect, useRef } from 'react'
import { X } from 'lucide-react'

export function Modal({ title, close, children, nameField, className }) {
  const dialog = useRef()
  useLayoutEffect(() => {
    const panel = dialog.current
    const opener = document.activeElement
    panel.showModal()
    nameField?.current?.focus()
    nameField?.current?.select()
    return () => {
      panel.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [nameField])
  return <dialog ref={dialog} className={className} onCancel={event => { event.preventDefault(); close?.() }} aria-label={title}>
    <div className="line"><h2>{title}</h2><button className="plain square" aria-label="Close" disabled={!close} onClick={close}><X/></button></div>
    {children}
  </dialog>
}
