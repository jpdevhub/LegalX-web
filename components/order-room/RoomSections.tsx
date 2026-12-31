'use client'

import { useEffect, useRef } from 'react'
import type { Room } from '@/lib/orderRoom'
import { Addons } from './Addons'
import { OrderCall } from './OrderCall'
import { OrderChat } from './OrderChat'
import { ReportProblem } from './ReportProblem'
import { Revisions } from './Revisions'
import { card, heading } from './ui'

/** Chat and voice, add-ons and revisions, with the anchors notifications point at. */
export function RoomSections({ orderId, room, onChanged }: { orderId: string; room: Room; onChanged: () => void }) {
  // The sections appear after the page does, so the browser's own jump to the
  // #chat / #addons / #revision in a notification link finds nothing.
  const jumped = useRef(false)
  useEffect(() => {
    if (jumped.current) return
    jumped.current = true
    const id = window.location.hash.slice(1)
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }))
  }, [])

  return (
    <>
      <section id="chat" className={card} aria-label="Order chat">
        <h2 className={heading}>
          {room.role === 'lawyer' ? 'Chat with your client' : 'Chat with your lawyer'}
          {room.chat.unread > 0 && <span className="ml-2 text-[12px] rounded-full bg-primary text-white px-2 py-0.5 align-middle">{room.chat.unread} new</span>}
        </h2>
        {!room.awaitingLawyer && <OrderCall orderId={orderId} room={room} onChanged={onChanged} />}
        <OrderChat orderId={orderId} room={room} onChanged={onChanged} />
      </section>
      <Addons orderId={orderId} room={room} onChanged={onChanged} />
      <Revisions orderId={orderId} room={room} onChanged={onChanged} />
      {room.actions.reportProblem && <ReportProblem orderId={orderId} onChanged={onChanged} />}
    </>
  )
}
