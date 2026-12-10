import type { Metadata } from 'next'
import { isUuid } from '@/lib/orderLogic'
import { Suspense } from 'react'
import { notFound } from 'next/navigation'
import { OrderDetailView } from '@/components/sections/orders/OrderDetailView'

export const metadata: Metadata = { title: 'Your order', robots: { index: false, follow: false } }

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  // A mangled id would only produce a validation error from the API; say "not found" instead.
  if (!isUuid(id)) notFound()
  return (
    <Suspense fallback={null}>
      <OrderDetailView orderId={id} />
    </Suspense>
  )
}
