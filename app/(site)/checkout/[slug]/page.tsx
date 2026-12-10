import { notFound, redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getDocument } from '@/lib/documents'
import { isUuid } from '@/lib/orderLogic'
import { Checkout } from '@/components/sections/orders/Checkout'

interface Props {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ lawyer?: string }>
}

// A payment page has no business in a search index.
export const metadata: Metadata = { title: 'Order your document', robots: { index: false, follow: false } }

export default async function CheckoutPage({ params, searchParams }: Props) {
  const { slug } = await params
  const { lawyer } = await searchParams
  const doc = getDocument(slug)
  if (!doc) notFound()
  // No lawyer chosen (or a mangled link): back to the list, where the choice is made.
  if (!lawyer || !isUuid(lawyer)) redirect(`/documents/${slug}#lawyers`)
  return <Checkout doc={doc} lawyerId={lawyer} />
}
