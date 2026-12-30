import type { Metadata } from 'next'
import Link from 'next/link'
import { StatusScreen, statusPrimary, statusSecondary } from '@/components/ui/StatusScreen'

export const metadata: Metadata = { title: 'Page not found' }

export default function NotFound() {
  return (
    <StatusScreen
      code="404"
      title="Ye page nahi mila"
      actions={
        <>
          <Link href="/" className={statusPrimary}>Home par jao</Link>
          <Link href="/talk-to-lawyer" className={statusSecondary}>Talk to a lawyer</Link>
        </>
      }
    >
      <p>Link galat ho sakta hai, ya page hata diya gaya hai.</p>
    </StatusScreen>
  )
}
