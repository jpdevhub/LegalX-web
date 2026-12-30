'use client'

import './globals.css'
import { ErrorScreen } from '@/components/ui/ErrorScreen'

/** Replaces the root layout when that itself fails, hence its own html and body. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en" className="dark">
      <body className="font-sans antialiased">
        <title>Kuch galat ho gaya | LegalXOnline</title>
        <ErrorScreen digest={error.digest} />
      </body>
    </html>
  )
}
