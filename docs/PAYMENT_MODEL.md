# Digvo — model Payment / Invoice / Payout (Fala 1)

Stan dziś (Fala 0): tylko **kaucja lite** na `Booking.payment_status`
(`AWAITING_TRANSFER` → `TRANSFER_REPORTED` → `DEPOSIT_CONFIRMED`) + IBAN org.
Brak osobnych tabel pieniędzy, FV, take-rate, zwrotu kaucji.

## Cel Fali 1

Rozdzielić: **opłatę wynajmu**, **kaucję**, **dopłatę (extend)**, **zwrot/hold**,
później **wypłatę do vendora** i **FV**.

## Proponowane enumy

```text
PaymentKind:     RENTAL | DEPOSIT | EXTENSION | DAMAGE | REFUND
PaymentMethod:   BANK_TRANSFER | CARD | BLIK | OTHER
LedgerStatus:    DUE | REPORTED | CONFIRMED | FAILED | REFUNDED | HELD
InvoiceStatus:   DRAFT | ISSUED | CORRECTED | VOID
PayoutStatus:    PENDING | SCHEDULED | PAID | FAILED