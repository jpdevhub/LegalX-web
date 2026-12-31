import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { OfferRequestView } from '@/components/sections/orders/OfferRequestView'
import { isUuid } from '@/lib/orderLogic'

export const metadata: Metadata = { title: 'A lawyer for your order', robots: { index: false, follow: false } }

export default async function OfferRequestPage({ params }: { params: Promise<{ id: string; requestId: string }> }) {
  const { id, requestId } = await params
  if (!isUuid(id) || !isUuid(requestId)) notFound()
  return <OfferRequestView orderId={id} requestId={requestId} />
}
