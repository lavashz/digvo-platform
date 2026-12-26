import os
import math
from fastapi.responses import Response
from app.pdf_generator import generate_booking_pdf, generate_invoice_pdf
from app.mailer import (
    send_booking_confirmation,
    send_booking_status_notice,
    send_payment_notice,
    send_invoice_notice,
    send_account_created,
    send_password_change_confirm,
    send_password_changed_notice,
    send_password_reset,
)
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID
from fastapi import FastAPI, Depends, HTTPException, status, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload
from app.database import SessionLocal
from app.models import (
    User, UserRole, Machine, OperatorProfile, TransportVehicle,
    OperatorQualification, Booking, BookingStatus, PaymentStatus,
    UnavailabilityBlock, HandoverProtocol, Qualification, Organization, Payment, Invoice, Review,
    BookingMessage, BookingDispute, BookingThreadRead, Payout,
)
from app.schemas import (
    BookingCreate, BookingResponse, BookingQuoteResponse, BookingStatusUpdate,
    BookingScheduleUpdate, BookingPaymentUpdate,
    HandoverCreate, BlockCreate, LoginRequest, MachineCreate, MachineUpdate, TokenResponse, RegisterRequest,
    NipLookupResponse, VendorRegisterRequest,
    WARSAW, OrganizationUpdate, ExtensionPaymentUpdate, DepositSettlementUpdate, RentalPaymentUpdate, OnlinePayConfirm, StripePayConfirm, ReviewCreate,
    MessageCreate, DisputeOpen, DisputeResolve, InvoiceKsefUpdate,
    ProfileUpdate, PasswordChange, PasswordConfirm, PasswordForgot, PasswordReset,
)
from app.auth import verify_password, create_access_token, get_current_user, hash_password
from datetime import timezone
import re
import jwt
from app.auth import SECRET_KEY, ALGORITHM
from app.nip_lookup import lookup_nip, normalize_nip, nip_checksum_ok
from stripe import StripeClient


def _token_response(user: User) -> TokenResponse:
    return TokenResponse(
        access_token=create_access_token(user.id, user.role.value),
        user_id=user.id,
        full_name=user.full_name,
        role=user.role.value,
        organization_id=user.organization_id,
    )


def _machine_in_scope(user: User, machine: Machine) -> bool:
    if user.role == UserRole.ADMIN:
        return True
    if not user.organization_id:
        return False
    return machine.organization_id == user.organization_id


def _assert_machine_scope(user: User, machine: Machine) -> None:
    if not _machine_in_scope(user, machine):
        raise HTTPException(
            status_code=403,
            detail="Brak dostępu do zasobów tej wypożyczalni.",
        )
      
        
def _payment_fields(booking: Booking, machine: Machine | None = None) -> dict:
    deposit_required = float(machine.deposit_amount) if machine else 0.0
    status = (
        booking.payment_status.value
        if getattr(booking, "payment_status", None)
        else PaymentStatus.AWAITING_TRANSFER.value
    )
    payee = None
    iban = None
    if machine is not None:
        org = getattr(machine, "organization", None)
        if org is not None and getattr(org, "name", None):
            payee = org.name
            iban = getattr(org, "bank_account", None) or None
        elif getattr(machine, "organization_name", None):
            payee = machine.organization_name
    return {
        "payment_status": status,
        "deposit_paid": float(booking.deposit_paid or 0),
        "deposit_required": deposit_required,
        "deposit_payee": payee,
        "deposit_iban": iban,
        "deposit_transfer_title": f"DIGVO-{str(booking.id)[:8].upper()}",
    }

def _open_extension_payment(db: Session, booking_id: UUID) -> Payment | None:
    return db.execute(
        select(Payment)
        .where(
            Payment.booking_id == booking_id,
            Payment.kind == "EXTENSION",
            Payment.status.in_(("DUE", "REPORTED")),
        )
        .order_by(Payment.created_at.desc())
        .limit(1)
    ).scalars().first()


def _extension_fields(db: Session, booking: Booking) -> dict:
    pay = _open_extension_payment(db, booking.id)
    title = f"DIGVO-EXT-{str(booking.id)[:8].upper()}"
    if not pay:
        return {
            "extension_due_net": 0.0,
            "extension_status": None,
            "extension_transfer_title": title,
        }
    return {
        "extension_due_net": float(pay.amount_net),
        "extension_status": pay.status,
        "extension_transfer_title": title,
    }      


def _settlement_payment(db: Session, booking_id: UUID) -> Payment | None:
    rows = db.execute(
        select(Payment)
        .where(
            Payment.booking_id == booking_id,
            Payment.kind.in_(("REFUND", "DAMAGE")),
        )
        .order_by(Payment.created_at.desc())
    ).scalars().all()
    for row in rows:
        if row.kind == "DAMAGE" or row.status == "HELD":
            return row
    return rows[0] if rows else None


def _settlement_fields(db: Session, booking: Booking) -> dict:
    pay = _settlement_payment(db, booking.id)
    if not pay:
        return {
            "deposit_settlement": None,
            "deposit_hold_net": 0.0,
            "deposit_refund_net": 0.0,
        }
    if pay.kind == "DAMAGE" or pay.status == "HELD":
        return {
            "deposit_settlement": "HELD",
            "deposit_hold_net": float(pay.amount_net),
            "deposit_refund_net": 0.0,
        }
    return {
        "deposit_settlement": "REFUNDED",
        "deposit_hold_net": 0.0,
        "deposit_refund_net": float(pay.amount_net),
    }


def _rental_payment(db: Session, booking_id: UUID) -> Payment | None:
    return db.execute(
        select(Payment)
        .where(
            Payment.booking_id == booking_id,
            Payment.kind == "RENTAL",
        )
        .order_by(Payment.created_at.desc())
        .limit(1)
    ).scalars().first()


def _extension_amount_sum(db: Session, booking_id: UUID) -> Decimal:
    rows = db.execute(
        select(Payment).where(
            Payment.booking_id == booking_id,
            Payment.kind == "EXTENSION",
        )
    ).scalars().all()
    total = Decimal("0.00")
    for row in rows:
        total += Decimal(str(row.amount_net or 0))
    return total.quantize(Decimal("0.01"))


def _rental_fields(db: Session, booking: Booking) -> dict:
    title = f"DIGVO-RENT-{str(booking.id)[:8].upper()}"
    pay = _rental_payment(db, booking.id)
    if pay:
        return {
            "rental_due_net": float(pay.amount_net),
            "rental_status": pay.status,
            "rental_transfer_title": title,
        }
    legacy = (
        Decimal(str(booking.total_price_net or 0)) - _extension_amount_sum(db, booking.id)
    ).quantize(Decimal("0.01"))
    if legacy < Decimal("0.00"):
        legacy = Decimal("0.00")
    return {
        "rental_due_net": float(legacy),
        "rental_status": "DUE" if legacy > Decimal("0.00") else None,
        "rental_transfer_title": title,
    }


def _ensure_rental_payment(db: Session, booking: Booking, machine: Machine) -> Payment:
    pay = _rental_payment(db, booking.id)
    if pay:
        return pay
    amount = Decimal(str(_rental_fields(db, booking)["rental_due_net"])).quantize(Decimal("0.01"))
    pay = Payment(
        booking_id=booking.id,
        organization_id=machine.organization_id,
        payer_user_id=booking.client_id,
        kind="RENTAL",
        method="BANK_TRANSFER",
        amount_net=amount,
        amount_gross=(amount * Decimal("1.23")).quantize(Decimal("0.01")),
        currency="PLN",
        status="DUE",
        external_ref=f"DIGVO-RENT-{str(booking.id)[:8].upper()}",
    )
    db.add(pay)
    db.flush()
    return pay


def _invoice_for_booking(db: Session, booking_id: UUID) -> Invoice | None:
    return db.execute(
        select(Invoice).where(Invoice.booking_id == booking_id)
    ).scalars().first()


def _confirmed_billable_net(db: Session, booking_id: UUID) -> Decimal:
    rows = db.execute(
        select(Payment).where(
            Payment.booking_id == booking_id,
            Payment.kind.in_(("RENTAL", "EXTENSION")),
            Payment.status == "CONFIRMED",
        )
    ).scalars().all()
    total = Decimal("0.00")
    for row in rows:
        total += Decimal(str(row.amount_net or 0))
    return total.quantize(Decimal("0.01"))


def _ensure_invoice_draft(db: Session, booking: Booking, machine: Machine | None) -> Invoice | None:
    rental = _rental_payment(db, booking.id)
    if not rental or rental.status != "CONFIRMED":
        return _invoice_for_booking(db, booking.id)
    amount = _confirmed_billable_net(db, booking.id)
    if amount <= Decimal("0.00"):
        return _invoice_for_booking(db, booking.id)
    org = db.get(Organization, machine.organization_id) if machine and machine.organization_id else None
    inv = _invoice_for_booking(db, booking.id)
    if inv:
        gross = (amount * Decimal("1.23")).quantize(Decimal("0.01"))
        if inv.status == "DRAFT":
            inv.amount_net = amount
            inv.amount_gross = gross
        elif inv.status in ("ISSUED", "CORRECTED") and Decimal(str(inv.amount_net)) != amount:
            inv.amount_net = amount
            inv.amount_gross = gross
            inv.status = "CORRECTED"
            inv.ksef_number = None
        return inv
    inv = Invoice(
        booking_id=booking.id,
        organization_id=machine.organization_id if machine else None,
        client_id=booking.client_id,
        number=f"DIGVO-FV-{str(booking.id)[:8].upper()}",
        status="DRAFT",
        amount_net=amount,
        amount_gross=(amount * Decimal("1.23")).quantize(Decimal("0.01")),
        currency="PLN",
        issuer_name=org.name if org else None,
        issuer_tax_id=org.tax_id if org else None,
    )
    db.add(inv)
    db.flush()
    return inv


def _fee_bps() -> int:
    raw = (os.getenv("DIGVO_FEE_BPS") or "1000").strip()
    try:
        value = int(raw)
    except ValueError:
        value = 1000
    return max(0, min(value, 5000))


def _payout_for_booking(db: Session, booking_id: UUID) -> Payout | None:
    return db.execute(
        select(Payout).where(Payout.booking_id == booking_id)
    ).scalars().first()


def _confirmed_billable_rows(db: Session, booking_id: UUID) -> list[Payment]:
    return db.execute(
        select(Payment).where(
            Payment.booking_id == booking_id,
            Payment.kind.in_(("RENTAL", "EXTENSION")),
            Payment.status == "CONFIRMED",
        )
    ).scalars().all()


def _payout_rail(rows: list[Payment]) -> str:
    methods = {(row.method or "BANK_TRANSFER").upper() for row in rows}
    online = bool(methods & {"CARD", "BLIK"})
    transfer = bool(methods - {"CARD", "BLIK"})
    if online and transfer:
        return "MIXED"
    if online:
        return "PLATFORM"
    return "VENDOR"


def _dispute_open(db: Session, booking_id: UUID) -> bool:
    dispute = db.execute(
        select(BookingDispute).where(BookingDispute.booking_id == booking_id)
    ).scalars().first()
    return bool(dispute and dispute.status == "OPEN")


def _sync_payout(db: Session, booking: Booking, machine: Machine | None) -> Payout | None:
    if not machine or not machine.organization_id:
        return _payout_for_booking(db, booking.id)
    rows = _confirmed_billable_rows(db, booking.id)
    amount = Decimal("0.00")
    for row in rows:
        amount += Decimal(str(row.amount_net or 0))
    amount = amount.quantize(Decimal("0.01"))
    existing = _payout_for_booking(db, booking.id)
    if amount <= Decimal("0.00"):
        return existing
    fee_bps = _fee_bps()
    fee_net = (amount * Decimal(fee_bps) / Decimal(10000)).quantize(Decimal("0.01"))
    vendor_net = (amount - fee_net).quantize(Decimal("0.01"))
    rail = _payout_rail(rows)
    closed = booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED)
    next_status = "PENDING" if closed and not _dispute_open(db, booking.id) else "WAITING"
    if existing:
        changed = (
            Decimal(str(existing.billable_net)) != amount
            or Decimal(str(existing.fee_net)) != fee_net
            or existing.rail != rail
        )
        existing.billable_net = amount
        existing.fee_bps = fee_bps
        existing.fee_net = fee_net
        existing.vendor_net = vendor_net
        existing.rail = rail
        existing.organization_id = machine.organization_id
        if existing.status == "SETTLED" and changed:
            existing.status = next_status
            existing.settled_at = None
            existing.settled_by = None
        elif existing.status != "SETTLED":
            existing.status = next_status
        return existing
    payout = Payout(
        booking_id=booking.id,
        organization_id=machine.organization_id,
        billable_net=amount,
        fee_bps=fee_bps,
        fee_net=fee_net,
        vendor_net=vendor_net,
        rail=rail,
        status=next_status,
    )
    db.add(payout)
    db.flush()
    return payout


def _payout_payload(db: Session, payout: Payout) -> dict:
    booking = db.get(Booking, payout.booking_id)
    machine = db.get(Machine, booking.machine_id) if booking else None
    org = db.get(Organization, payout.organization_id)
    return {
        "id": str(payout.id),
        "booking_id": str(payout.booking_id),
        "organization_id": str(payout.organization_id),
        "organization_name": org.name if org else None,
        "machine_name": machine.name if machine else None,
        "booking_status": booking.status.value if booking else None,
        "billable_net": float(payout.billable_net),
        "fee_bps": payout.fee_bps,
        "fee_net": float(payout.fee_net),
        "vendor_net": float(payout.vendor_net),
        "rail": payout.rail,
        "status": payout.status,
        "settled_at": payout.settled_at.isoformat() if payout.settled_at else None,
    }
    

def _invoice_fields(db: Session, booking: Booking, machine: Machine | None) -> dict:
    inv = _ensure_invoice_draft(db, booking, machine)
    if not inv:
        return {
            "invoice_number": None,
            "invoice_status": None,
            "invoice_amount_net": 0,
            "invoice_issuer": None,
            "invoice_ksef_number": None,
        }
    return {
        "invoice_number": inv.number,
        "invoice_status": inv.status,
        "invoice_amount_net": float(inv.amount_net),
        "invoice_issuer": inv.issuer_name,
        "invoice_ksef_number": inv.ksef_number,
    }


def _clean_ksef_number(value: str | None) -> str | None:
    raw = (value or "").strip().upper().replace(" ", "")
    if not raw:
        return None
    if not re.fullmatch(r"\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}", raw):
        raise HTTPException(
            status_code=400,
            detail="Numer KSeF: NIP-RRRRMMDD-12 znaków-2 znaki.",
        )
    return raw


def _sandbox_pay_enabled() -> bool:
    return (os.getenv("PAY_SANDBOX") or "").strip() == "1"


def _stripe_enabled() -> bool:
    return bool((os.getenv("STRIPE_SECRET_KEY") or "").strip())


def _stripe_client() -> StripeClient:
    return StripeClient((os.getenv("STRIPE_SECRET_KEY") or "").strip())


def _lines_grosze(lines: list[dict]) -> int:
    total = sum(Decimal(str(line["amount_net"])) for line in lines)
    return int((total * Decimal("100")).quantize(Decimal("1")))


def _apply_online_payment(db: Session, booking: Booking, machine: Machine, method: str) -> None:
    lines = _online_open_lines(db, booking, machine)
    if not lines:
        return
    now = datetime.now(WARSAW)
    kinds = {line["kind"] for line in lines}
    if "DEPOSIT" in kinds:
        booking.payment_status = PaymentStatus.DEPOSIT_CONFIRMED
        booking.deposit_paid = machine.deposit_amount
    if "RENTAL" in kinds:
        pay = _ensure_rental_payment(db, booking, machine)
        pay.status = "CONFIRMED"
        pay.method = method
        pay.confirmed_at = now
        if not pay.reported_at:
            pay.reported_at = now
    if "EXTENSION" in kinds:
        pay = _open_extension_payment(db, booking.id)
        if pay:
            pay.status = "CONFIRMED"
            pay.method = method
            pay.confirmed_at = now
            if not pay.reported_at:
                pay.reported_at = now
    if "RENTAL" in kinds or "EXTENSION" in kinds:
        _ensure_invoice_draft(db, booking, machine)
        _sync_payout(db, booking, machine)
        

def _online_open_lines(db: Session, booking: Booking, machine: Machine) -> list[dict]:
    lines: list[dict] = []
    if booking.status in (BookingStatus.CANCELLED, BookingStatus.PENDING):
        return lines
    deposit = Decimal(str(machine.deposit_amount or 0)).quantize(Decimal("0.01"))
    if deposit > Decimal("0.00") and booking.payment_status != PaymentStatus.DEPOSIT_CONFIRMED:
        lines.append({"kind": "DEPOSIT", "label": "Kaucja", "amount_net": float(deposit)})
    rental = _rental_fields(db, booking)
    if Decimal(str(rental["rental_due_net"] or 0)) > Decimal("0.00") and rental["rental_status"] != "CONFIRMED":
        lines.append({"kind": "RENTAL", "label": "Najem", "amount_net": float(rental["rental_due_net"])})
    extension = _extension_fields(db, booking)
    if extension["extension_status"] in ("DUE", "REPORTED"):
        lines.append({"kind": "EXTENSION", "label": "Dopłata", "amount_net": float(extension["extension_due_net"] or 0)})
    return lines


def _online_token(user_id: UUID, booking_id: UUID) -> str:
    payload = {
        "sub": str(user_id),
        "bid": str(booking_id),
        "purpose": "online_pay",
        "exp": datetime.now(timezone.utc) + timedelta(minutes=30),
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def _read_online_token(token: str) -> tuple[UUID, UUID]:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(status_code=400, detail="Link płatności wygasł albo jest nieprawidłowy.")
    if payload.get("purpose") != "online_pay":
        raise HTTPException(status_code=400, detail="Link płatności jest nieprawidłowy.")
    return UUID(str(payload.get("sub"))), UUID(str(payload.get("bid")))


app = FastAPI(
    title="Digvo API",
    description="System rezerwacji sprzętu budowlanego, operatorów i logistyki transportu",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
        

AVG_TRANSPORT_SPEED_KMH = 45.0
TRANSPORT_LOAD_HOURS = 0.5
DEFAULT_TRANSPORT_BUFFER_HOURS = 1.0


def calculate_distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    straight_km = 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return round(straight_km * 1.25, 1)


def estimate_transport_buffer_hours(distance_km: float | None) -> float:
    if distance_km is None or distance_km <= 0:
        return DEFAULT_TRANSPORT_BUFFER_HOURS
    hours = (distance_km / AVG_TRANSPORT_SPEED_KMH) + TRANSPORT_LOAD_HOURS
    return round(max(DEFAULT_TRANSPORT_BUFFER_HOURS, hours), 2)


def resolve_delivery_distance_km(org, payload: BookingCreate) -> float | None:
    if not payload.with_transport:
        return None
    if payload.delivery_lat is None or payload.delivery_lng is None:
        return None
    if not org or org.base_lat is None or org.base_lng is None:
        return None
    return calculate_distance_km(
        float(org.base_lat),
        float(org.base_lng),
        float(payload.delivery_lat),
        float(payload.delivery_lng),
    )


def _week_window(start_time: datetime) -> tuple[datetime, datetime]:
    local = start_time
    week_start = (local - timedelta(days=local.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return week_start, week_start + timedelta(days=7)


def operator_week_load_hours(
    db: Session, operator_id, start_time: datetime
) -> float:
    week_start, week_end = _week_window(start_time)
    bookings = db.execute(
        select(Booking).where(
            Booking.operator_id == operator_id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < week_end,
            Booking.end_time > week_start,
        )
    ).scalars().all()
    total = 0.0
    for b in bookings:
        total += (b.end_time - b.start_time).total_seconds() / 3600.0
    return round(total, 2)


def score_operator(
    db: Session,
    op: OperatorProfile,
    machine: Machine,
    start_time: datetime,
    end_time: datetime,
) -> float:
    """
    Wyższa punktacja = lepszy wybór.
    - mniej godzin w tygodniu (balans obciążenia)
    - dłuższa ważność uprawnienia do tej maszyny
    - lekko niższa stawka godzinowa
    """
    load_h = operator_week_load_hours(db, op.user_id, start_time)
    load_score = max(0.0, 40.0 - load_h)

    qual = db.execute(
        select(OperatorQualification).where(
            OperatorQualification.operator_id == op.user_id,
            OperatorQualification.qualification_id == machine.required_qualification_id,
        )
    ).scalars().first()
    days_left = 0
    if qual and qual.valid_until:
        days_left = max(0, (qual.valid_until - end_time.date()).days)
    qual_score = min(30.0, days_left / 30.0)  # max 30 pkt (~2.5 roku)

    rate = float(op.hourly_rate_net)
    rate_score = max(0.0, 30.0 - (rate / 5.0))  # tańszy lekko wyżej

    return round(load_score + qual_score + rate_score, 2)


def find_available_operator(
    db: Session,
    machine: Machine,
    start_time: datetime,
    end_time: datetime,
    exclude_booking_id: UUID | None = None,
) -> OperatorProfile | None:
    qualified_ops = db.execute(
        select(OperatorProfile)
        .join(OperatorQualification)
        .where(
            OperatorProfile.organization_id == machine.organization_id,
            OperatorProfile.is_active == True,
            OperatorQualification.qualification_id == machine.required_qualification_id,
            OperatorQualification.valid_until >= end_time.date(),
        )
    ).scalars().all()

    best: OperatorProfile | None = None
    best_score = -1.0

    for op in qualified_ops:
        busy_q = select(Booking).where(
            Booking.operator_id == op.user_id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < end_time,
            Booking.end_time > start_time,
        )
        if exclude_booking_id is not None:
            busy_q = busy_q.where(Booking.id != exclude_booking_id)
        op_busy = db.execute(busy_q.limit(1)).scalars().first()

        op_blocked = db.execute(
            select(UnavailabilityBlock).where(
                UnavailabilityBlock.operator_id == op.user_id,
                UnavailabilityBlock.start_time < end_time,
                UnavailabilityBlock.end_time > start_time,
            ).limit(1)
        ).scalars().first()

        if op_busy or op_blocked:
            continue

        score = score_operator(db, op, machine, start_time, end_time)
        if score > best_score:
            best_score = score
            best = op

    return best


def find_available_transport(
    db: Session,
    machine: Machine,
    start_time: datetime,
    end_time: datetime,
    transport_buffer: timedelta | None = None,
    exclude_booking_id: UUID | None = None,
) -> TransportVehicle | None:
    buffer = transport_buffer or timedelta(0)
    window_start = start_time - buffer
    window_end = end_time + buffer

    vehicles = db.execute(
        select(TransportVehicle).where(
            TransportVehicle.organization_id == machine.organization_id,
            TransportVehicle.is_active == True,
        )
    ).scalars().all()

    for vehicle in vehicles:
        busy_q = select(Booking).where(
            Booking.transport_vehicle_id == vehicle.id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < window_end,
            Booking.end_time > window_start,
        )
        if exclude_booking_id is not None:
            busy_q = busy_q.where(Booking.id != exclude_booking_id)
        busy = db.execute(busy_q.limit(1)).scalars().first()
        if not busy:
            return vehicle
    return None


@app.get("/")
def health_check():
    return {"status": "ok", "service": "Digvo Backend API v1.0 (JWT Protected)"}


@app.get("/fx/eur")
def get_eur_rate():
    """Kurs EUR/PLN z NBP (tabela A) — do wielowalutowości marketplace."""
    import json
    from urllib.request import urlopen, Request

    try:
        req = Request(
            "https://api.nbp.pl/api/exchangerates/rates/a/eur/?format=json",
            headers={"Accept": "application/json", "User-Agent": "Digvo/1.0"},
        )
        with urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        rate = float(payload["rates"][0]["mid"])
        return {
            "currency": "EUR",
            "rate": rate,
            "date": payload["rates"][0]["effectiveDate"],
            "source": "NBP",
        }
    except Exception:
        # fallback, żeby UI nie padał przy awarii NBP
        return {"currency": "EUR", "rate": 4.25, "date": None, "source": "fallback"}


@app.post("/auth/login", response_model=TokenResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    user = db.execute(select(User).where(User.email == payload.email)).scalar_one_or_none()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Nieprawidłowy adres e-mail lub hasło."
        )

    return _token_response(user)
    

@app.get("/auth/nip/{nip}", response_model=NipLookupResponse)
def auth_lookup_nip(nip: str):
    return NipLookupResponse(**lookup_nip(nip))
    

@app.post("/auth/register", response_model=TokenResponse, status_code=201)
def register(payload: RegisterRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Konto z tym adresem e-mail już istnieje.")

    organization_id = None
    full_name = payload.full_name.strip()

    nip_raw = (payload.nip or "").strip()
    if nip_raw:
        info = lookup_nip(nip_raw)
        if not info["ok"]:
            raise HTTPException(status_code=400, detail=info["error"] or "Nieprawidłowy NIP.")
        nip = info["nip"]
        org = db.execute(
            select(Organization).where(Organization.tax_id == nip)
        ).scalar_one_or_none()
        if org is None:
            org_name = info["name"] or full_name
            org = Organization(
                name=org_name,
                tax_id=nip,
                is_vendor=False,
            )
            db.add(org)
            db.flush()
        organization_id = org.id
        if info["name"] and (
            full_name.lower() in ("", "firma", "nazwa firmy")
            or full_name == payload.email
        ):
            full_name = info["name"]
        elif info["name"] and len(full_name) < 3:
            full_name = info["name"]

    user = User(
        email=email,
        password_hash=hash_password(payload.password),
        full_name=full_name,
        phone=payload.phone.strip(),
        role=UserRole.CLIENT,
        organization_id=organization_id,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Konflikt danych przy rejestracji (e-mail lub NIP).")
    db.refresh(user)
    send_account_created(to_email=user.email, full_name=user.full_name, vendor=False)

    return _token_response(user)


@app.post("/vendors/register", response_model=TokenResponse, status_code=201)
def register_vendor(payload: VendorRegisterRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Konto z tym adresem e-mail już istnieje.")

    info = lookup_nip(payload.nip)
    if not info["ok"]:
        raise HTTPException(status_code=400, detail=info["error"] or "Nieprawidłowy NIP.")

    nip = info["nip"]
    org = db.execute(
        select(Organization).where(Organization.tax_id == nip)
    ).scalar_one_or_none()
    if org is None:
        org = Organization(
            name=info["name"] or payload.full_name.strip(),
            tax_id=nip,
            is_vendor=True,
        )
        db.add(org)
        db.flush()
    else:
        if not org.is_vendor:
            org.is_vendor = True
        if info["name"]:
            org.name = info["name"]

    user = User(
        email=email,
        password_hash=hash_password(payload.password),
        full_name=payload.full_name.strip(),
        phone=payload.phone.strip(),
        role=UserRole.DISPATCHER,
        organization_id=org.id,
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Konflikt danych przy rejestracji wypożyczalni.")
    db.refresh(user)
    send_account_created(to_email=user.email, full_name=user.full_name, vendor=True)
    return _token_response(user)


def _profile_payload(user: User) -> dict:
    return {
        "id": str(user.id),
        "email": user.email,
        "full_name": user.full_name,
        "phone": user.phone,
        "role": user.role.value,
        "organization_id": str(user.organization_id) if user.organization_id else None,
    }


@app.get("/auth/me")
def read_me(current_user: User = Depends(get_current_user)):
    return _profile_payload(current_user)


@app.patch("/auth/me")
def update_me(
    payload: ProfileUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    user = db.get(User, current_user.id)
    if not user:
        raise HTTPException(status_code=401, detail="Użytkownik nie istnieje.")
    data = payload.model_dump(exclude_unset=True)
    if "full_name" in data and data["full_name"] is not None:
        user.full_name = data["full_name"].strip()
    if "phone" in data and data["phone"] is not None:
        user.phone = data["phone"].strip()
    db.commit()
    db.refresh(user)
    return _profile_payload(user)


@app.patch("/auth/password")
def change_password(
    payload: PasswordChange,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    user = db.get(User, current_user.id)
    if not user:
        raise HTTPException(status_code=401, detail="Użytkownik nie istnieje.")
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=400, detail="Obecne hasło jest nieprawidłowe.")
    if payload.current_password == payload.new_password:
        raise HTTPException(status_code=400, detail="Nowe hasło musi być inne niż obecne.")

    expire = datetime.now(timezone.utc) + timedelta(minutes=30)
    token = jwt.encode(
        {
            "sub": str(user.id),
            "purpose": "password_change",
            "pwd": user.password_hash,
            "new_hash": hash_password(payload.new_password),
            "exp": expire,
        },
        SECRET_KEY,
        algorithm=ALGORITHM,
    )
    frontend = (os.getenv("FRONTEND_URL") or "http://localhost:3000").rstrip("/")
    confirm_url = f"{frontend}/konto/potwierdzenie-hasla?token={token}"
    sent = send_password_change_confirm(
        to_email=user.email,
        full_name=user.full_name,
        confirm_url=confirm_url,
    )
    if not sent:
        raise HTTPException(
            status_code=503,
            detail="Nie udało się wysłać wiadomości z potwierdzeniem. Hasło nie zostało zmienione.",
        )
    return {
        "message": "Na adres e-mail konta wysłaliśmy link. Hasło zmieni się po jego otwarciu.",
        "pending": True,
    }


@app.post("/auth/password/confirm")
def confirm_password_change(payload: PasswordConfirm, db: Session = Depends(get_db)):
    try:
        data = jwt.decode(payload.token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(status_code=400, detail="Link potwierdzający jest nieprawidłowy albo wygasł.")
    if data.get("purpose") != "password_change" or not data.get("sub") or not data.get("new_hash"):
        raise HTTPException(status_code=400, detail="Link potwierdzający jest nieprawidłowy albo wygasł.")
    try:
        user_id = UUID(str(data["sub"]))
    except ValueError:
        raise HTTPException(status_code=400, detail="Link potwierdzający jest nieprawidłowy albo wygasł.")
    user = db.get(User, user_id)
    if not user or user.password_hash != data.get("pwd"):
        raise HTTPException(status_code=400, detail="Link potwierdzający jest nieprawidłowy albo wygasł.")
    user.password_hash = str(data["new_hash"])
    db.commit()
    send_password_changed_notice(to_email=user.email, full_name=user.full_name)
    return {"message": "Hasło zostało zmienione."}


@app.post("/auth/password/forgot")
def forgot_password(payload: PasswordForgot, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    message = "Jeśli konto z tym adresem istnieje, wysłaliśmy link do ustawienia nowego hasła."
    if not user:
        return {"message": message}
    expire = datetime.now(timezone.utc) + timedelta(minutes=30)
    token = jwt.encode(
        {
            "sub": str(user.id),
            "purpose": "password_reset",
            "pwd": user.password_hash,
            "exp": expire,
        },
        SECRET_KEY,
        algorithm=ALGORITHM,
    )
    frontend = (os.getenv("FRONTEND_URL") or "http://localhost:3000").rstrip("/")
    reset_url = f"{frontend}/konto/reset-hasla?token={token}"
    sent = send_password_reset(to_email=user.email, full_name=user.full_name, reset_url=reset_url)
    if not sent:
        raise HTTPException(
            status_code=503,
            detail="Nie udało się wysłać wiadomości z linkiem. Hasło nie zostało zmienione.",
        )
    return {"message": message}


@app.post("/auth/password/reset")
def reset_password(payload: PasswordReset, db: Session = Depends(get_db)):
    try:
        data = jwt.decode(payload.token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(status_code=400, detail="Link do ustawienia hasła jest nieprawidłowy albo wygasł.")
    if data.get("purpose") != "password_reset" or not data.get("sub") or not data.get("pwd"):
        raise HTTPException(status_code=400, detail="Link do ustawienia hasła jest nieprawidłowy albo wygasł.")
    try:
        user_id = UUID(str(data["sub"]))
    except ValueError:
        raise HTTPException(status_code=400, detail="Link do ustawienia hasła jest nieprawidłowy albo wygasł.")
    user = db.get(User, user_id)
    if not user or user.password_hash != data.get("pwd"):
        raise HTTPException(status_code=400, detail="Link do ustawienia hasła jest nieprawidłowy albo wygasł.")
    user.password_hash = hash_password(payload.new_password)
    db.commit()
    send_password_changed_notice(to_email=user.email, full_name=user.full_name)
    return {"message": "Hasło zostało zmienione."}


@app.get("/machines")
def list_machines(
    from_date: str | None = None,
    to_date: str | None = None,
    db: Session = Depends(get_db),
):
    machines = db.execute(
        select(Machine)
        .options(joinedload(Machine.organization))
        .where(Machine.is_published.is_(True))
    ).scalars().unique().all()

    window_start = window_end = None
    if from_date and to_date:
        try:
            start_d = datetime.strptime(from_date, "%Y-%m-%d").date()
            end_d = datetime.strptime(to_date, "%Y-%m-%d").date()
        except ValueError:
            raise HTTPException(status_code=400, detail="from_date/to_date w formacie YYYY-MM-DD")
        if end_d < start_d:
            raise HTTPException(status_code=400, detail="to_date musi być >= from_date")
        window_start = datetime.combine(start_d, datetime.min.time()).replace(tzinfo=WARSAW)
        window_end = datetime.combine(end_d, datetime.max.time()).replace(tzinfo=WARSAW)

    result = []
    for m in machines:
        if window_start is not None and window_end is not None:
            if m.udt_valid_until and m.udt_valid_until < end_d:
                continue
            buffer = timedelta(hours=m.service_buffer_hours)
            busy_booking = db.execute(
                select(Booking.id).where(
                    Booking.machine_id == m.id,
                    Booking.status != BookingStatus.CANCELLED,
                    Booking.start_time < window_end + buffer,
                    Booking.end_time > window_start - buffer,
                ).limit(1)
            ).first()
            if busy_booking:
                continue
            busy_block = db.execute(
                select(UnavailabilityBlock.id).where(
                    UnavailabilityBlock.machine_id == m.id,
                    UnavailabilityBlock.start_time < window_end + buffer,
                    UnavailabilityBlock.end_time > window_start,
                ).limit(1)
            ).first()
            if busy_block:
                continue

        result.append({
            "id": str(m.id),
            "organization_id": str(m.organization_id),
            "organization_name": m.organization.name if m.organization else None,
            "base_lat": float(m.organization.base_lat) if m.organization and m.organization.base_lat is not None else None,
            "base_lng": float(m.organization.base_lng) if m.organization and m.organization.base_lng is not None else None,
            "name": m.name,
            "category": m.category,
            "daily_rate_net": float(m.daily_rate_net),
            "deposit_amount": float(m.deposit_amount),
            "transport_rate_per_km": float(m.transport_rate_per_km),
            "service_buffer_hours": m.service_buffer_hours,
            "udt_valid_until": m.udt_valid_until.isoformat() if m.udt_valid_until else None,
            "udt_document_url": m.udt_document_url,
            "image_url": m.image_url,
            "is_published": bool(m.is_published),
        })
    return result

def _public_machine(m: Machine) -> dict:
    return {
        "id": str(m.id),
        "organization_id": str(m.organization_id),
        "organization_name": m.organization.name if m.organization else None,
        "name": m.name,
        "category": m.category,
        "daily_rate_net": float(m.daily_rate_net),
        "deposit_amount": float(m.deposit_amount),
        "transport_rate_per_km": float(m.transport_rate_per_km),
        "service_buffer_hours": m.service_buffer_hours,
        "udt_valid_until": m.udt_valid_until.isoformat() if m.udt_valid_until else None,
        "udt_document_url": m.udt_document_url,
        "image_url": m.image_url,
        "is_published": bool(m.is_published),
    }


@app.get("/vendors/{vendor_id}")
def get_public_vendor(vendor_id: UUID, db: Session = Depends(get_db)):
    org = db.get(Organization, vendor_id)
    if not org or not org.is_vendor:
        raise HTTPException(status_code=404, detail="Nie znaleziono wypożyczalni.")
    machines = db.execute(
        select(Machine)
        .options(joinedload(Machine.organization))
        .where(
            Machine.organization_id == org.id,
            Machine.is_published.is_(True),
        )
        .order_by(Machine.name.asc())
    ).scalars().unique().all()
    reviews = db.execute(
        select(Review)
        .where(Review.organization_id == org.id)
        .order_by(Review.created_at.desc())
    ).scalars().all()
    rating_count = len(reviews)
    rating_avg = (
        round(sum(r.rating for r in reviews) / rating_count, 1) if rating_count else None
    )
    return {
        "id": str(org.id),
        "name": org.name,
        "base_lat": float(org.base_lat) if org.base_lat is not None else None,
        "base_lng": float(org.base_lng) if org.base_lng is not None else None,
        "oc_valid_until": org.oc_valid_until.isoformat() if org.oc_valid_until else None,
        "oc_policy_url": org.oc_policy_url,
        "machine_count": len(machines),
        "machines": [_public_machine(m) for m in machines],
        "rating_avg": rating_avg,
        "rating_count": rating_count,
        "reviews": [
            {
                "rating": r.rating,
                "comment": r.comment,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in reviews[:20]
        ],
    }

   
@app.get("/machines/fleet")
def list_fleet_machines(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor widzi flotę.")
    q = select(Machine).options(joinedload(Machine.organization)).order_by(Machine.name.asc())
    if current_user.role != UserRole.ADMIN:
        if not current_user.organization_id:
            return []
        q = q.where(Machine.organization_id == current_user.organization_id)
    machines = db.execute(q).scalars().unique().all()
    return [
        {
            "id": str(m.id),
            "organization_id": str(m.organization_id),
            "organization_name": m.organization.name if m.organization else None,
            "base_lat": float(m.organization.base_lat) if m.organization and m.organization.base_lat is not None else None,
            "base_lng": float(m.organization.base_lng) if m.organization and m.organization.base_lng is not None else None,
            "name": m.name,
            "category": m.category,
            "daily_rate_net": float(m.daily_rate_net),
            "deposit_amount": float(m.deposit_amount),
            "transport_rate_per_km": float(m.transport_rate_per_km),
            "service_buffer_hours": m.service_buffer_hours,
            "udt_valid_until": m.udt_valid_until.isoformat() if m.udt_valid_until else None,
            "udt_document_url": m.udt_document_url,
            "image_url": m.image_url,
            "is_published": bool(m.is_published),
        }
        for m in machines
    ]
    
@app.get("/machines/{machine_id}/availability")
def machine_availability(
    machine_id: str,
    from_date: str,
    to_date: str,
    db: Session = Depends(get_db),
):
    """Zwraca zajęte dni (rezerwacje + blokady + bufor serwisowy) do oznaczenia w kalendarzu."""
    try:
        start_d = datetime.strptime(from_date, "%Y-%m-%d").date()
        end_d = datetime.strptime(to_date, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="from_date/to_date w formacie YYYY-MM-DD")

    if end_d < start_d:
        raise HTTPException(status_code=400, detail="to_date musi być >= from_date")

    machine = db.get(Machine, machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    window_start = datetime.combine(start_d, datetime.min.time()).replace(tzinfo=WARSAW)
    window_end = datetime.combine(end_d, datetime.max.time()).replace(tzinfo=WARSAW)
    buffer = timedelta(hours=machine.service_buffer_hours)

    bookings = db.execute(
        select(Booking).where(
            Booking.machine_id == machine_id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < window_end + buffer,
            Booking.end_time > window_start - buffer,
        )
    ).scalars().all()

    blocks = db.execute(
        select(UnavailabilityBlock).where(
            UnavailabilityBlock.machine_id == machine_id,
            UnavailabilityBlock.start_time < window_end + buffer,
            UnavailabilityBlock.end_time > window_start - buffer,
        )
    ).scalars().all()

    busy: set[str] = set()

    def mark_range(a: datetime, b: datetime):
        # oznacz każdy dzień kalendarzowy nachodzący na przedział [a, b)
        cur = a.astimezone(WARSAW).date() if a.tzinfo else a.date()
        last = (b - timedelta(seconds=1)).astimezone(WARSAW).date() if b.tzinfo else (b - timedelta(seconds=1)).date()
        d = cur
        while d <= last:
            if start_d <= d <= end_d:
                busy.add(d.isoformat())
            d += timedelta(days=1)

    for b in bookings:
        mark_range(b.start_time - buffer, b.end_time + buffer)

    for bl in blocks:
        mark_range(bl.start_time, bl.end_time + buffer)

    return {
        "machine_id": machine_id,
        "from_date": from_date,
        "to_date": to_date,
        "service_buffer_hours": machine.service_buffer_hours,
        "busy_dates": sorted(busy),
    }

@app.post("/bookings/quote", response_model=BookingQuoteResponse)
def quote_booking(payload: BookingCreate, db: Session = Depends(get_db)):
    if payload.end_time <= payload.start_time:
        raise HTTPException(status_code=400, detail="Data zakończenia musi być późniejsza niż rozpoczęcia.")

    machine = db.execute(
        select(Machine)
        .options(joinedload(Machine.organization))
        .where(Machine.id == payload.machine_id)
    ).scalars().first()
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    unavailable_reason = None

    if machine.udt_valid_until and machine.udt_valid_until < payload.end_time.date():
        unavailable_reason = f"Maszyna ma nieważny przegląd UDT (ważny do {machine.udt_valid_until.isoformat()})."

    buffer = timedelta(hours=machine.service_buffer_hours)
    if not unavailable_reason:
        machine_block = db.execute(
            select(UnavailabilityBlock).where(
                UnavailabilityBlock.machine_id == payload.machine_id,
                UnavailabilityBlock.start_time < payload.end_time + buffer,
                UnavailabilityBlock.end_time > payload.start_time,
            ).limit(1)
        ).scalars().first()
        if machine_block:
            unavailable_reason = f"Maszyna jest zablokowana serwisowo ({machine_block.reason.value}) w tym terminie."

    if not unavailable_reason:
        buffered_conflict = db.execute(
            select(Booking).where(
                Booking.machine_id == machine.id,
                Booking.status != BookingStatus.CANCELLED,
                Booking.start_time < payload.end_time + buffer,
                Booking.end_time > payload.start_time - buffer,
            ).limit(1)
        ).scalars().first()
        if buffered_conflict:
            unavailable_reason = f"Maszyna niedostępna — wymagany bufor serwisowy {machine.service_buffer_hours} h."

    org = machine.organization
    distance_km = resolve_delivery_distance_km(org, payload)
    transport_buffer_hours = (
        estimate_transport_buffer_hours(distance_km) if payload.with_transport else None
    )
    transport_buffer = (
        timedelta(hours=transport_buffer_hours) if transport_buffer_hours is not None else None
    )

    assigned_op = None
    if payload.with_operator and not unavailable_reason:
        assigned_op = find_available_operator(db, machine, payload.start_time, payload.end_time)
        if not assigned_op:
            unavailable_reason = "Brak wolnego operatora z wymaganymi uprawnieniami UDT w tym terminie."

    if payload.with_transport and not unavailable_reason:
        assigned_vehicle = find_available_transport(
            db, machine, payload.start_time, payload.end_time, transport_buffer
        )
        if not assigned_vehicle:
            unavailable_reason = (
                "Brak wolnego pojazdu transportowego u tego dostawcy w wybranym terminie "
                f"(wraz z buforem logistycznym {transport_buffer_hours} h)."
            )

    total_hours = Decimal(str((payload.end_time - payload.start_time).total_seconds() / 3600))
    rental_days = max(Decimal("1"), Decimal(str(math.ceil(float(total_hours) / 24))))
    machine_cost = (rental_days * machine.daily_rate_net).quantize(Decimal("0.01"))

    operator_rate = assigned_op.hourly_rate_net if assigned_op else Decimal("0.00")
    if payload.with_operator and assigned_op is None:
        preview_op = db.execute(
            select(OperatorProfile).where(
                OperatorProfile.organization_id == machine.organization_id,
                OperatorProfile.is_active == True,
            ).limit(1)
        ).scalars().first()
        if preview_op:
            operator_rate = preview_op.hourly_rate_net

    operator_cost = (total_hours * operator_rate).quantize(Decimal("0.01")) if payload.with_operator else Decimal("0.00")

    transport_cost = Decimal("0.00")
    if distance_km is not None:
        transport_cost = (Decimal(str(distance_km * 2)) * machine.transport_rate_per_km).quantize(Decimal("0.01"))

    total_net = (machine_cost + operator_cost + transport_cost).quantize(Decimal("0.01"))
    total_gross = (total_net * Decimal("1.23")).quantize(Decimal("0.01"))

    assigned_operator_name = None
    operator_selection_score = None
    operator_week_load = None
    if assigned_op is not None:
        op_user = db.get(User, assigned_op.user_id)
        assigned_operator_name = op_user.full_name if op_user else None
        operator_selection_score = score_operator(
            db, assigned_op, machine, payload.start_time, payload.end_time
        )
        operator_week_load = operator_week_load_hours(
            db, assigned_op.user_id, payload.start_time
        )

    return BookingQuoteResponse(
        hours=float(total_hours),
        days=int(rental_days),
        machine_cost=machine_cost,
        operator_cost=operator_cost,
        operator_hourly_rate=operator_rate if payload.with_operator else None,
        transport_cost=transport_cost,
        distance_km_one_way=distance_km,
        transport_buffer_hours=transport_buffer_hours,
        total_net=total_net,
        total_gross=total_gross,
        deposit_amount=machine.deposit_amount,
        available=unavailable_reason is None,
        unavailable_reason=unavailable_reason,
        assigned_operator_name=assigned_operator_name,
        operator_selection_score=operator_selection_score,
        operator_week_load_hours=operator_week_load,
    )


@app.post("/bookings", response_model=BookingResponse, status_code=201)
def create_booking(
    payload: BookingCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if payload.end_time <= payload.start_time:
        raise HTTPException(status_code=400, detail="Data zakończenia musi być późniejsza niż rozpoczęcia.")

    machine = db.execute(
        select(Machine)
        .options(joinedload(Machine.organization))
        .where(Machine.id == payload.machine_id)
    ).scalars().first()
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    if machine.udt_valid_until and machine.udt_valid_until < payload.end_time.date():
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna ma nieważny przegląd UDT (ważny do {machine.udt_valid_until.isoformat()})."
        )

    buffer = timedelta(hours=machine.service_buffer_hours)
    effective_end = payload.end_time + buffer

    machine_block = db.execute(
        select(UnavailabilityBlock).where(
            UnavailabilityBlock.machine_id == payload.machine_id,
            UnavailabilityBlock.start_time < effective_end,
            UnavailabilityBlock.end_time > payload.start_time
        ).limit(1)
    ).scalars().first()

    if machine_block:
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna jest zablokowana serwisowo ({machine_block.reason.value}) w tym terminie."
        )

    buffered_conflict = db.execute(
        select(Booking).where(
            Booking.machine_id == machine.id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < payload.end_time + buffer,
            Booking.end_time > payload.start_time - buffer,
        ).limit(1)
    ).scalars().first()
    if buffered_conflict:
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna niedostępna — wymagany bufor serwisowy {machine.service_buffer_hours} h po poprzednim zleceniu."
        )

    org = machine.organization
    distance_km = resolve_delivery_distance_km(org, payload)
    transport_buffer_hours = (
        estimate_transport_buffer_hours(distance_km) if payload.with_transport else None
    )
    transport_buffer = (
        timedelta(hours=transport_buffer_hours) if transport_buffer_hours is not None else None
    )

    assigned_op = None
    if payload.with_operator:
        assigned_op = find_available_operator(db, machine, payload.start_time, payload.end_time)
        if not assigned_op:
            raise HTTPException(status_code=409, detail="Brak wolnego operatora z wymaganymi uprawnieniami UDT w tym terminie.")

    assigned_vehicle = None
    if payload.with_transport:
        assigned_vehicle = find_available_transport(
            db, machine, payload.start_time, payload.end_time, transport_buffer
        )
        if not assigned_vehicle:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Brak wolnego pojazdu transportowego u tego dostawcy w wybranym terminie "
                    f"(wraz z buforem logistycznym {transport_buffer_hours} h)."
                ),
            )

    total_hours = Decimal(str((payload.end_time - payload.start_time).total_seconds() / 3600))
    rental_days = max(Decimal("1"), Decimal(str(math.ceil(float(total_hours) / 24))))

    machine_cost = rental_days * machine.daily_rate_net
    operator_cost = (total_hours * assigned_op.hourly_rate_net) if assigned_op else Decimal("0.00")

    transport_cost = Decimal("0.00")
    if distance_km is not None:
        transport_cost = Decimal(str(distance_km * 2)) * machine.transport_rate_per_km

    total_price = (machine_cost + operator_cost + transport_cost).quantize(Decimal("0.01"))

    new_booking = Booking(
        client_id=current_user.id,
        machine_id=machine.id,
        operator_id=assigned_op.user_id if assigned_op else None,
        transport_vehicle_id=assigned_vehicle.id if assigned_vehicle else None,
        start_time=payload.start_time,
        end_time=payload.end_time,
        with_operator=payload.with_operator,
        with_transport=payload.with_transport,
        delivery_address=payload.delivery_address,
        delivery_lat=payload.delivery_lat,
        delivery_lng=payload.delivery_lng,
        total_price_net=total_price,
        deposit_paid=Decimal("0.00"),
        has_damage_waiver=payload.has_damage_waiver,
         status=BookingStatus.PENDING,
        payment_status=PaymentStatus.AWAITING_TRANSFER,
    )

    try:
        db.add(new_booking)
        db.commit()
        db.refresh(new_booking)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Konflikt terminów! Maszyna, operator lub transport zostali właśnie zarezerwowani.",
        )
    db.add(
        Payment(
            booking_id=new_booking.id,
            organization_id=machine.organization_id,
            payer_user_id=current_user.id,
            kind="RENTAL",
            method="BANK_TRANSFER",
            amount_net=total_price,
            amount_gross=(total_price * Decimal("1.23")).quantize(Decimal("0.01")),
            currency="PLN",
            status="DUE",
            external_ref=f"DIGVO-RENT-{str(new_booking.id)[:8].upper()}",
        )
    )
    db.commit()
    
    try:
        client = current_user
        operator = None
        if new_booking.operator_id:
            operator = db.get(User, new_booking.operator_id)
        protocols = []
        vendor_org = machine.organization if machine else None
        client_org = None
        if client and client.organization_id:
            client_org = db.get(Organization, client.organization_id)
        pdf_bytes = generate_booking_pdf(
            new_booking,
            machine,
            client,
            operator,
            protocols,
            vendor_name=vendor_org.name if vendor_org else None,
            vendor_nip=vendor_org.tax_id if vendor_org else None,
            client_org_name=client_org.name if client_org else None,
            client_nip=client_org.tax_id if client_org else None,
        )
        send_booking_confirmation(
            to_email=current_user.email,
            booking_id=str(new_booking.id),
            machine_name=machine.name,
            start_time=new_booking.start_time.isoformat(sep=" ", timespec="minutes"),
            end_time=new_booking.end_time.isoformat(sep=" ", timespec="minutes"),
            total_net=str(new_booking.total_price_net),
            pdf_bytes=pdf_bytes,
        )
    except Exception:
        pass

    return BookingResponse(
        id=new_booking.id,
        machine_id=new_booking.machine_id,
        operator_id=new_booking.operator_id,
        start_time=new_booking.start_time,
        end_time=new_booking.end_time,
        with_operator=new_booking.with_operator,
        with_transport=new_booking.with_transport,
        delivery_address=new_booking.delivery_address,
        total_price_net=new_booking.total_price_net,
        deposit_amount=machine.deposit_amount,
        status=new_booking.status.value
    )

def _booking_list_rows(db: Session, bookings: list[Booking], current_user: User) -> list[dict]:
    if not bookings:
        return []
    booking_ids = [booking.id for booking in bookings]
    machine_ids = {booking.machine_id for booking in bookings}
    machines = {
        machine.id: machine
        for machine in db.execute(
            select(Machine)
            .options(joinedload(Machine.organization))
            .where(Machine.id.in_(machine_ids))
        ).scalars().unique().all()
    }
    user_ids = {booking.client_id for booking in bookings}
    user_ids.update(booking.operator_id for booking in bookings if booking.operator_id)
    users = {
        user.id: user
        for user in db.execute(select(User).where(User.id.in_(user_ids))).scalars().all()
    }
    protocols_by_booking: dict = {booking_id: [] for booking_id in booking_ids}
    for protocol in db.execute(
        select(HandoverProtocol).where(HandoverProtocol.booking_id.in_(booking_ids))
    ).scalars().all():
        protocols_by_booking[protocol.booking_id].append(protocol)
    payments_by_booking: dict = {booking_id: [] for booking_id in booking_ids}
    for payment in db.execute(
        select(Payment).where(Payment.booking_id.in_(booking_ids))
    ).scalars().all():
        payments_by_booking[payment.booking_id].append(payment)
    invoices = {
        invoice.booking_id: invoice
        for invoice in db.execute(
            select(Invoice).where(Invoice.booking_id.in_(booking_ids))
        ).scalars().all()
    }
    reviews = {
        review.booking_id: review
        for review in db.execute(
            select(Review).where(Review.booking_id.in_(booking_ids))
        ).scalars().all()
    }
    disputes = {
        dispute.booking_id: dispute.status
        for dispute in db.execute(
            select(BookingDispute).where(BookingDispute.booking_id.in_(booking_ids))
        ).scalars().all()
    }
    unread = _unread_counts(db, booking_ids, current_user.id)

    def newest(rows: list[Payment]) -> list[Payment]:
        return sorted(rows, key=lambda row: row.created_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)

    result = []
    for booking in bookings:
        machine = machines.get(booking.machine_id)
        client = users.get(booking.client_id)
        operator = users.get(booking.operator_id) if booking.operator_id else None
        payments = payments_by_booking.get(booking.id, [])
        extension_title = f"DIGVO-EXT-{str(booking.id)[:8].upper()}"
        open_extensions = newest([
            payment for payment in payments
            if payment.kind == "EXTENSION" and payment.status in ("DUE", "REPORTED")
        ])
        extension = open_extensions[0] if open_extensions else None
        settlements = newest([
            payment for payment in payments
            if payment.kind in ("REFUND", "DAMAGE")
        ])
        settlement = None
        for payment in settlements:
            if payment.kind == "DAMAGE" or payment.status == "HELD":
                settlement = payment
                break
        if settlement is None and settlements:
            settlement = settlements[0]
        rentals = newest([payment for payment in payments if payment.kind == "RENTAL"])
        rental = rentals[0] if rentals else None
        rental_title = f"DIGVO-RENT-{str(booking.id)[:8].upper()}"
        if rental:
            rental_due = float(rental.amount_net)
            rental_status = rental.status
        else:
            extension_sum = Decimal("0.00")
            for payment in payments:
                if payment.kind == "EXTENSION":
                    extension_sum += Decimal(str(payment.amount_net or 0))
            legacy = (
                Decimal(str(booking.total_price_net or 0)) - extension_sum
            ).quantize(Decimal("0.01"))
            if legacy < Decimal("0.00"):
                legacy = Decimal("0.00")
            rental_due = float(legacy)
            rental_status = "DUE" if legacy > Decimal("0.00") else None
        if settlement is None:
            settlement_fields = {
                "deposit_settlement": None,
                "deposit_hold_net": 0.0,
                "deposit_refund_net": 0.0,
            }
        elif settlement.kind == "DAMAGE" or settlement.status == "HELD":
            settlement_fields = {
                "deposit_settlement": "HELD",
                "deposit_hold_net": float(settlement.amount_net),
                "deposit_refund_net": 0.0,
            }
        else:
            settlement_fields = {
                "deposit_settlement": "REFUNDED",
                "deposit_hold_net": 0.0,
                "deposit_refund_net": float(settlement.amount_net),
            }
        invoice = invoices.get(booking.id)
        review = reviews.get(booking.id)
        result.append({
            "id": str(booking.id),
            "client_id": str(booking.client_id),
            "client_name": client.full_name if client else None,
            "client_email": client.email if client else None,
            "client_phone": client.phone if client else None,
            "machine_id": str(booking.machine_id),
            "machine_name": machine.name if machine else None,
            "machine_category": machine.category if machine else None,
            "organization_name": (
                machine.organization.name
                if machine and getattr(machine, "organization", None)
                else None
            ),
            "image_url": machine.image_url if machine else None,
            "operator_id": str(booking.operator_id) if booking.operator_id else None,
            "operator_name": operator.full_name if operator else None,
            "start_time": booking.start_time,
            "end_time": booking.end_time,
            "delivery_address": booking.delivery_address,
            "total_price_net": float(booking.total_price_net),
            "status": booking.status.value,
            **_payment_fields(booking, machine),
            "extension_due_net": float(extension.amount_net) if extension else 0.0,
            "extension_status": extension.status if extension else None,
            "extension_transfer_title": extension_title,
            **settlement_fields,
            "rental_due_net": rental_due,
            "rental_status": rental_status,
            "rental_transfer_title": rental_title,
            "invoice_number": invoice.number if invoice else None,
            "invoice_status": invoice.status if invoice else None,
            "invoice_amount_net": float(invoice.amount_net) if invoice else 0,
            "invoice_issuer": invoice.issuer_name if invoice else None,
            "invoice_ksef_number": invoice.ksef_number if invoice else None,
            "review_rating": review.rating if review else None,
            "review_comment": review.comment if review else None,
            "dispute_status": disputes.get(booking.id),
            "unread_count": unread.get(booking.id, 0),
            "protocols": [
                {
                    "protocol_type": protocol.protocol_type,
                    "engine_hours_reading": float(protocol.engine_hours_reading),
                    "created_at": protocol.created_at,
                }
                for protocol in protocols_by_booking.get(booking.id, [])
            ],
        })
    return result


@app.get("/bookings")
def list_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.OPERATOR, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Brak dostępu do listy rezerwacji.")

    q = (
        select(Booking)
        .join(Machine, Booking.machine_id == Machine.id)
        .order_by(Booking.start_time.desc())
    )
    if current_user.role != UserRole.ADMIN:
        if not current_user.organization_id:
            return []
        q = q.where(Machine.organization_id == current_user.organization_id)

    if current_user.role == UserRole.OPERATOR:
        q = q.where(Booking.operator_id == current_user.id)

    bookings = db.execute(q).scalars().unique().all()
    return _booking_list_rows(db, bookings, current_user)


@app.patch("/bookings/{booking_id}/status")
def update_booking_status(
    booking_id: UUID,
    payload: BookingStatusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):

    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")

    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    is_client_owner = (
        current_user.role == UserRole.CLIENT
        and booking.client_id == current_user.id
    )
    is_staff = current_user.role in (UserRole.DISPATCHER, UserRole.ADMIN)

    if is_client_owner:
        if payload.status != BookingStatus.CANCELLED:
            raise HTTPException(
                status_code=403,
                detail="Klient może tylko anulować rezerwację.",
            )
        if booking.status not in (BookingStatus.CONFIRMED, BookingStatus.PENDING):
            raise HTTPException(
                status_code=409,
                detail="Można anulować tylko rezerwację oczekującą lub potwierdzoną.",
            )
        if booking.status == BookingStatus.IN_PROGRESS:
            raise HTTPException(
                status_code=409,
                detail="Zlecenie w trakcie — anulowanie tylko przez wypożyczalnię.",
            )
    elif is_staff:
        _assert_machine_scope(current_user, machine)
    else:
        raise HTTPException(status_code=403, detail="Brak uprawnień do zmiany statusu.")
    
    if booking.status == BookingStatus.PENDING and payload.status not in (
        BookingStatus.CONFIRMED,
        BookingStatus.CANCELLED,
    ):
        raise HTTPException(
            status_code=409,
            detail="Oczekującą rezerwację można tylko zaakceptować albo odrzucić.",
        )
    if payload.status == BookingStatus.CONFIRMED and booking.status != BookingStatus.PENDING:
        raise HTTPException(
            status_code=409,
            detail="Akceptacja jest możliwa tylko dla rezerwacji oczekującej.",
        )

    booking.status = payload.status
    _sync_payout(db, booking, machine)
    db.commit()
    db.refresh(booking)
    
    try:
        client = db.get(User, booking.client_id)
        if client and client.email:
            send_booking_status_notice(
                to_email=client.email,
                booking_id=str(booking.id),
                machine_name=machine.name,
                status=booking.status.value,
                start_time=booking.start_time.isoformat(sep=" ", timespec="minutes"),
                end_time=booking.end_time.isoformat(sep=" ", timespec="minutes"),
            )
    except Exception:
        pass

    return {"id": str(booking.id), "status": booking.status.value}
    

@app.patch("/bookings/{booking_id}/payment")
def update_booking_payment(
    booking_id: UUID,
    payload: BookingPaymentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")

    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    try:
        new_status = PaymentStatus(payload.payment_status)
    except ValueError:
        raise HTTPException(status_code=400, detail="Nieprawidłowy status płatności.")

    is_client = (
        current_user.role == UserRole.CLIENT
        and booking.client_id == current_user.id
    )
    is_staff = current_user.role in (UserRole.DISPATCHER, UserRole.ADMIN)

    if is_client:
        if new_status != PaymentStatus.TRANSFER_REPORTED:
            raise HTTPException(
                status_code=403,
                detail="Klient może tylko zgłosić przelew kaucji.",
            )
        if booking.payment_status not in (
            PaymentStatus.AWAITING_TRANSFER,
            PaymentStatus.TRANSFER_REPORTED,
        ):
            raise HTTPException(status_code=409, detail="Kaucja jest już potwierdzona.")
        booking.payment_status = PaymentStatus.TRANSFER_REPORTED
    elif is_staff:
        _assert_machine_scope(current_user, machine)
        booking.payment_status = new_status
        if new_status == PaymentStatus.DEPOSIT_CONFIRMED:
            booking.deposit_paid = machine.deposit_amount
        elif new_status == PaymentStatus.AWAITING_TRANSFER:
            booking.deposit_paid = Decimal("0.00")
    else:
        raise HTTPException(status_code=403, detail="Brak uprawnień do płatności.")
    if booking.status == BookingStatus.PENDING:
        raise HTTPException(status_code=409, detail="Rezerwacja czeka na akceptację wypożyczalni.")
    
    db.commit()
    db.refresh(booking)
    
    try:
        client = db.get(User, booking.client_id)
        if is_client and booking.payment_status == PaymentStatus.TRANSFER_REPORTED:
            if client and client.email:
                send_payment_notice(
                    to_email=client.email,
                    booking_id=str(booking.id),
                    machine_name=machine.name,
                    payment_status="TRANSFER_REPORTED",
                    notify_role="client",
                )
            staff_to = (os.getenv("MAIL_DISPATCHER") or "").strip()
            if staff_to:
                send_payment_notice(
                    to_email=staff_to,
                    booking_id=str(booking.id),
                    machine_name=machine.name,
                    payment_status="TRANSFER_REPORTED",
                    notify_role="staff",
                )
        elif is_staff and client and client.email:
            send_payment_notice(
                to_email=client.email,
                booking_id=str(booking.id),
                machine_name=machine.name,
                payment_status=booking.payment_status.value,
                notify_role="client",
            )
    except Exception:
        pass

    return {
        "id": str(booking.id),
        **_payment_fields(booking, machine),
    }
    

@app.patch("/bookings/{booking_id}/schedule")
def update_booking_schedule(
    booking_id: UUID,
    payload: BookingScheduleUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    
    if payload.end_time <= payload.start_time:
        raise HTTPException(status_code=400, detail="Data zakończenia musi być późniejsza niż rozpoczęcia.")

    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")

    is_staff = current_user.role in (UserRole.DISPATCHER, UserRole.ADMIN)
    is_owner = (
        current_user.role == UserRole.CLIENT
        and booking.client_id == current_user.id
    )
    if not is_staff and not is_owner:
        raise HTTPException(status_code=403, detail="Brak uprawnień do zmiany harmonogramu.")

    if is_owner and not is_staff:
        same_start = abs((payload.start_time - booking.start_time).total_seconds()) < 2
        same_machine = payload.machine_id is None or payload.machine_id == booking.machine_id
        delta = payload.end_time - booking.end_time
        days = round(delta.total_seconds() / 86400)
        exact_day = abs(delta.total_seconds() - days * 86400) < 2
        if not (same_start and same_machine and exact_day and 1 <= days <= 7):
            raise HTTPException(
                status_code=400,
                detail="Możesz przedłużyć rezerwację o 1–7 dni (bez zmiany startu i maszyny).",
            )

    if booking.status == BookingStatus.CANCELLED:
        raise HTTPException(status_code=409, detail="Nie można przesuwać anulowanej rezerwacji.")
    if booking.status == BookingStatus.PENDING:
        raise HTTPException(status_code=409, detail="Rezerwacja czeka na akceptację wypożyczalni.")
    if booking.status == BookingStatus.COMPLETED:
        raise HTTPException(status_code=409, detail="Nie można przesuwać zakończonej rezerwacji.")
    
    target_machine_id = payload.machine_id or booking.machine_id
    machine = db.execute(
        select(Machine)
        .options(joinedload(Machine.organization))
        .where(Machine.id == target_machine_id)
    ).scalars().first()
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    
    if is_staff:
        _assert_machine_scope(current_user, machine)

    if machine.udt_valid_until and machine.udt_valid_until < payload.end_time.date():
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna ma nieważny przegląd UDT (ważny do {machine.udt_valid_until.isoformat()}).",
        )

    buffer = timedelta(hours=machine.service_buffer_hours)

    buffer = timedelta(hours=machine.service_buffer_hours)
    machine_block = db.execute(
        select(UnavailabilityBlock).where(
            UnavailabilityBlock.machine_id == machine.id,
            UnavailabilityBlock.start_time < payload.end_time + buffer,
            UnavailabilityBlock.end_time > payload.start_time,
        ).limit(1)
    ).scalars().first()
    if machine_block:
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna jest zablokowana serwisowo ({machine_block.reason.value}) w tym terminie.",
        )

    buffered_conflict = db.execute(
        select(Booking).where(
            Booking.machine_id == machine.id,
            Booking.id != booking.id,
            Booking.status != BookingStatus.CANCELLED,
            Booking.start_time < payload.end_time + buffer,
            Booking.end_time > payload.start_time - buffer,
        ).limit(1)
    ).scalars().first()
    if buffered_conflict:
        raise HTTPException(
            status_code=409,
            detail=f"Maszyna niedostępna — wymagany bufor serwisowy {machine.service_buffer_hours} h.",
        )

    org = machine.organization
    distance_km = None
    if booking.with_transport and booking.delivery_lat is not None and booking.delivery_lng is not None:
        if org and org.base_lat is not None and org.base_lng is not None:
            distance_km = calculate_distance_km(
                float(org.base_lat),
                float(org.base_lng),
                float(booking.delivery_lat),
                float(booking.delivery_lng),
            )

    transport_buffer_hours = (
        estimate_transport_buffer_hours(distance_km) if booking.with_transport else None
    )
    transport_buffer = (
        timedelta(hours=transport_buffer_hours) if transport_buffer_hours is not None else None
    )

    assigned_op = None
    if booking.with_operator:
        assigned_op = find_available_operator(
            db, machine, payload.start_time, payload.end_time, exclude_booking_id=booking.id
        )
        if not assigned_op:
            raise HTTPException(
                status_code=409,
                detail="Brak wolnego operatora z wymaganymi uprawnieniami UDT w tym terminie.",
            )

    assigned_vehicle = None
    if booking.with_transport:
        assigned_vehicle = find_available_transport(
            db,
            machine,
            payload.start_time,
            payload.end_time,
            transport_buffer,
            exclude_booking_id=booking.id,
        )
        if not assigned_vehicle:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Brak wolnego pojazdu transportowego u tego dostawcy w wybranym terminie "
                    f"(wraz z buforem logistycznym {transport_buffer_hours} h)."
                ),
            )

    total_hours = Decimal(str((payload.end_time - payload.start_time).total_seconds() / 3600))
    rental_days = max(Decimal("1"), Decimal(str(math.ceil(float(total_hours) / 24))))
    machine_cost = rental_days * machine.daily_rate_net
    operator_cost = (total_hours * assigned_op.hourly_rate_net) if assigned_op else Decimal("0.00")
    transport_cost = Decimal("0.00")
    if distance_km is not None:
        transport_cost = Decimal(str(distance_km * 2)) * machine.transport_rate_per_km
    total_price = (machine_cost + operator_cost + transport_cost).quantize(Decimal("0.01"))

    old_total = Decimal(str(booking.total_price_net or 0))
    booking.machine_id = machine.id
    booking.start_time = payload.start_time
    booking.end_time = payload.end_time
    booking.operator_id = assigned_op.user_id if assigned_op else None
    booking.transport_vehicle_id = assigned_vehicle.id if assigned_vehicle else None
    booking.total_price_net = total_price

    try:
        db.commit()
        db.refresh(booking)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Konflikt terminów! Maszyna, operator lub transport są niedostępni w tym oknie.",
        )
        
    delta = (Decimal(str(booking.total_price_net)) - old_total).quantize(Decimal("0.01"))
    if delta > Decimal("0.00"):
        existing = _open_extension_payment(db, booking.id)
        if existing and existing.status == "DUE":
            existing.amount_net = (Decimal(str(existing.amount_net)) + delta).quantize(Decimal("0.01"))
            existing.amount_gross = (existing.amount_net * Decimal("1.23")).quantize(Decimal("0.01"))
        else:
            db.add(
                Payment(
                    booking_id=booking.id,
                    organization_id=machine.organization_id,
                    payer_user_id=booking.client_id,
                    kind="EXTENSION",
                    method="BANK_TRANSFER",
                    amount_net=delta,
                    amount_gross=(delta * Decimal("1.23")).quantize(Decimal("0.01")),
                    currency="PLN",
                    status="DUE",
                    external_ref=f"DIGVO-EXT-{str(booking.id)[:8].upper()}",
                )
            )
        db.commit()
        db.refresh(booking)
        
    return {
        "id": str(booking.id),
        "machine_id": str(booking.machine_id),
        "operator_id": str(booking.operator_id) if booking.operator_id else None,
        "start_time": booking.start_time,
        "end_time": booking.end_time,
        "total_price_net": float(booking.total_price_net),
        "status": booking.status.value,
        **_extension_fields(db, booking),
    }

@app.post("/bookings/{booking_id}/handover", status_code=201)
def create_handover_protocol(
    booking_id: UUID,
    payload: HandoverCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if current_user.role not in (UserRole.OPERATOR, UserRole.DISPATCHER):
        raise HTTPException(status_code=403, detail="Brak uprawnień do sporządzania protokołu.")

    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    _assert_machine_scope(current_user, machine)

    existing = db.execute(
        select(HandoverProtocol).where(
            HandoverProtocol.booking_id == booking_id,
            HandoverProtocol.protocol_type == payload.protocol_type
        )
    ).scalar_one_or_none()

    if existing:
        raise HTTPException(status_code=409, detail=f"Protokół typu {payload.protocol_type} został już sporządzony.")

    if not payload.photo_data_url:
        raise HTTPException(status_code=400, detail="Wymagane zdjęcie licznika.")
    if not payload.signature_data_url:
        raise HTTPException(status_code=400, detail="Wymagany podpis na protokole.")

    if payload.protocol_type == "RETURN":
        pickup_row = db.execute(
            select(HandoverProtocol).where(
                HandoverProtocol.booking_id == booking_id,
                HandoverProtocol.protocol_type == "PICKUP",
            )
        ).scalar_one_or_none()
        if pickup_row and payload.engine_hours_reading < pickup_row.engine_hours_reading:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Odczyt zwrotu ({payload.engine_hours_reading}) nie może być mniejszy "
                    f"niż odbiór ({pickup_row.engine_hours_reading} mth)."
                ),
            )
    
    media: dict = {}
    if payload.notes:
        media["notes"] = payload.notes
    if payload.photo_data_url:
        media["meter_photo"] = payload.photo_data_url
    if payload.signature_data_url:
        media["signature"] = payload.signature_data_url

    protocol = HandoverProtocol(
        booking_id=booking_id,
        protocol_type=payload.protocol_type,
        engine_hours_reading=payload.engine_hours_reading,
        photos_urls=media,
    )
    db.add(protocol)

    if payload.protocol_type == "PICKUP" and booking.status == BookingStatus.CONFIRMED:
        booking.status = BookingStatus.IN_PROGRESS
    elif payload.protocol_type == "RETURN" and booking.status in (BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS):
        booking.status = BookingStatus.COMPLETED

    _sync_payout(db, booking, machine)
    db.commit()
    return {
        "message": f"Zapisano protokół {payload.protocol_type} ({payload.engine_hours_reading} mth).",
        "booking_status": booking.status.value
    }


@app.get("/blocks")
def list_blocks(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.OPERATOR, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Brak dostępu do blokad.")

    q = (
        select(UnavailabilityBlock)
        .join(Machine, UnavailabilityBlock.machine_id == Machine.id)
        .order_by(UnavailabilityBlock.start_time.asc())
    )
    if current_user.role != UserRole.ADMIN:
        if not current_user.organization_id:
            return []
        q = q.where(Machine.organization_id == current_user.organization_id)

    blocks = db.execute(q).scalars().unique().all()
    return [
        {
            "id": str(bl.id),
            "machine_id": str(bl.machine_id) if bl.machine_id else None,
            "start_time": bl.start_time.isoformat(),
            "end_time": bl.end_time.isoformat(),
            "reason": bl.reason.value,
        }
        for bl in blocks
    ]


@app.post("/blocks", status_code=201)
def create_block(
    payload: BlockCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor może zakładać blokady serwisowe.")

    if payload.end_time <= payload.start_time:
        raise HTTPException(status_code=400, detail="Data zakończenia blokady musi być późniejsza niż rozpoczęcia.")

    machine = db.get(Machine, payload.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    
    _assert_machine_scope(current_user, machine)
    block = UnavailabilityBlock(
        machine_id=payload.machine_id,
        start_time=payload.start_time,
        end_time=payload.end_time,
        reason=payload.reason
    )
    db.add(block)
    db.commit()
    db.refresh(block)
    return {"id": str(block.id), "message": f"Dodano blokadę serwisową ({block.reason.value}) dla {machine.name}."}

@app.get("/bookings/{booking_id}/pdf")
def download_booking_pdf(booking_id: UUID, db: Session = Depends(get_db)):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")

    machine = db.get(Machine, booking.machine_id)
    client = db.get(User, booking.client_id)
    operator = db.get(User, booking.operator_id) if booking.operator_id else None
    protocols = db.execute(
        select(HandoverProtocol).where(HandoverProtocol.booking_id == booking_id)
    ).scalars().all()

    vendor_org = machine.organization if machine else None
    if machine and machine.organization_id and not getattr(machine, "organization", None):
        _ = machine.organization
        vendor_org = machine.organization
    client_org = None
    if client and client.organization_id:
        client_org = db.get(Organization, client.organization_id)
    pdf_bytes = generate_booking_pdf(
        booking,
        machine,
        client,
        operator,
        list(protocols),
        vendor_name=vendor_org.name if vendor_org else None,
        vendor_nip=vendor_org.tax_id if vendor_org else None,
        client_org_name=client_org.name if client_org else None,
        client_nip=client_org.tax_id if client_org else None,
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename=digvo_protokol_{str(booking.id)[:8]}.pdf"}
    )


@app.get("/bookings/{booking_id}/invoice-pdf")
def download_invoice_pdf(booking_id: UUID, db: Session = Depends(get_db)):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    inv = _ensure_invoice_draft(db, booking, machine)
    if not inv:
        raise HTTPException(status_code=404, detail="Brak szkicu FV — najem nie jest potwierdzony.")
    db.commit()

    client = db.get(User, booking.client_id)
    client_org = db.get(Organization, client.organization_id) if client and client.organization_id else None
    pdf_bytes = generate_invoice_pdf(
        number=inv.number,
        status=inv.status,
        amount_net=inv.amount_net,
        amount_gross=inv.amount_gross,
        issuer_name=inv.issuer_name,
        issuer_tax_id=inv.issuer_tax_id,
        buyer_name=client_org.name if client_org else (client.full_name if client else None),
        buyer_tax_id=client_org.tax_id if client_org else None,
        machine_name=machine.name if machine else None,
        booking_id=str(booking.id),
        ksef_number=inv.ksef_number,
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename={inv.number}.pdf"},
    )
    
    
@app.delete("/blocks/{block_id}")
def delete_block(
    block_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor może usuwać blokady serwisowe.")

    block = db.get(UnavailabilityBlock, block_id)
    if not block:
        raise HTTPException(status_code=404, detail="Nie znaleziono blokady.")

    if block.machine_id:
        m = db.get(Machine, block.machine_id)
        if m:
            _assert_machine_scope(current_user, m)

    db.delete(block)
    db.commit()
    return {"message": "Blokada serwisowa została usunięta."}


@app.get("/bookings/my")
def list_my_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    bookings = db.execute(
        select(Booking)
        .where(Booking.client_id == current_user.id)
        .order_by(Booking.start_time.desc())
    ).scalars().all()
    return _booking_list_rows(db, bookings, current_user)


@app.post("/bookings/{booking_id}/review")
def create_booking_review(
    booking_id: UUID,
    payload: ReviewCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.CLIENT:
        raise HTTPException(status_code=403, detail="Opinię może dodać tylko klient.")
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    if booking.client_id != current_user.id:
        raise HTTPException(status_code=403, detail="To nie jest Twoja rezerwacja.")
    if booking.status != BookingStatus.COMPLETED:
        raise HTTPException(status_code=409, detail="Opinię można dodać po zakończeniu najmu.")
    existing = db.execute(select(Review).where(Review.booking_id == booking.id)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Ta rezerwacja ma już opinię.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    comment = (payload.comment or "").strip() or None
    review = Review(
        booking_id=booking.id,
        organization_id=machine.organization_id,
        client_id=current_user.id,
        rating=payload.rating,
        comment=comment,
    )
    db.add(review)
    db.commit()
    return {"rating": review.rating, "comment": review.comment}


def _booking_for_party(db: Session, booking_id: UUID, user: User) -> Booking:
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    if user.role == UserRole.CLIENT and booking.client_id == user.id:
        return booking
    if user.role == UserRole.ADMIN:
        return booking
    if user.role == UserRole.DISPATCHER:
        machine = db.get(Machine, booking.machine_id)
        if machine and user.organization_id and machine.organization_id == user.organization_id:
            return booking
    raise HTTPException(status_code=403, detail="Brak dostępu do tej rozmowy.")


def _dispute_payload(dispute: BookingDispute | None) -> dict | None:
    if not dispute:
        return None
    return {
        "status": dispute.status,
        "reason": dispute.reason,
        "details": dispute.details,
        "resolution": dispute.resolution,
        "created_at": dispute.created_at,
        "resolved_at": dispute.resolved_at,
    }


@app.get("/bookings/{booking_id}/thread")
def get_booking_thread(
    booking_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = _booking_for_party(db, booking_id, current_user)
    _mark_thread_read(db, booking.id, current_user.id)
    dispute = db.execute(
        select(BookingDispute).where(BookingDispute.booking_id == booking.id)
    ).scalar_one_or_none()
    rows = db.execute(
        select(BookingMessage)
        .where(BookingMessage.booking_id == booking.id)
        .order_by(BookingMessage.created_at.asc())
    ).scalars().all()
    sender_ids = {row.sender_id for row in rows}
    users = {}
    if sender_ids:
        users = {
            u.id: u
            for u in db.execute(select(User).where(User.id.in_(sender_ids))).scalars().all()
        }
    can_write = booking.status != BookingStatus.CANCELLED or (
        dispute is not None and dispute.status == "OPEN"
    )
    machine = db.get(Machine, booking.machine_id)
    db.commit()
    return {
        "can_write": can_write,
        "peer_last_read_at": _peer_last_read_at(db, booking, current_user),
        "booking": {
            "status": booking.status.value,
            "start_time": booking.start_time,
            "end_time": booking.end_time,
            "delivery_address": booking.delivery_address,
            "machine_name": machine.name if machine else None,
        },
        "dispute": _dispute_payload(dispute),
        "messages": [
            {
                "id": str(row.id),
                "body": row.body,
                "created_at": row.created_at,
                "mine": row.sender_id == current_user.id,
                "sender_name": users[row.sender_id].full_name if row.sender_id in users else None,
                "sender_role": users[row.sender_id].role.value if row.sender_id in users else None,
            }
            for row in rows
        ],
    }


@app.post("/bookings/{booking_id}/messages")
def post_booking_message(
    booking_id: UUID,
    payload: MessageCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = _booking_for_party(db, booking_id, current_user)
    dispute = db.execute(
        select(BookingDispute).where(BookingDispute.booking_id == booking.id)
    ).scalar_one_or_none()
    can_write = booking.status != BookingStatus.CANCELLED or (
        dispute is not None and dispute.status == "OPEN"
    )
    if not can_write:
        raise HTTPException(status_code=409, detail="Tej rezerwacji nie można już pisać.")
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="Wiadomość nie może być pusta.")
    message = BookingMessage(booking_id=booking.id, sender_id=current_user.id, body=body)
    db.add(message)
    db.commit()
    return {"id": str(message.id), "body": message.body}


@app.post("/bookings/{booking_id}/dispute")
def open_booking_dispute(
    booking_id: UUID,
    payload: DisputeOpen,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = _booking_for_party(db, booking_id, current_user)
    if booking.status not in (
        BookingStatus.CONFIRMED,
        BookingStatus.IN_PROGRESS,
        BookingStatus.COMPLETED,
    ):
        raise HTTPException(status_code=409, detail="Spór można otworzyć po akceptacji rezerwacji.")
    existing = db.execute(
        select(BookingDispute).where(BookingDispute.booking_id == booking.id)
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Ta rezerwacja ma już spór.")
    details = (payload.details or "").strip() or None
    dispute = BookingDispute(
        booking_id=booking.id,
        opened_by=current_user.id,
        reason=payload.reason,
        details=details,
        status="OPEN",
    )
    db.add(dispute)
    db.commit()
    return _dispute_payload(dispute)


@app.post("/bookings/{booking_id}/dispute/resolve")
def resolve_booking_dispute(
    booking_id: UUID,
    payload: DisputeResolve,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = _booking_for_party(db, booking_id, current_user)
    dispute = db.execute(
        select(BookingDispute).where(BookingDispute.booking_id == booking.id)
    ).scalar_one_or_none()
    if not dispute:
        raise HTTPException(status_code=404, detail="Nie znaleziono sporu.")
    if dispute.status != "OPEN":
        raise HTTPException(status_code=409, detail="Ten spór jest już zamknięty.")
    dispute.status = "RESOLVED"
    dispute.resolution = (payload.resolution or "").strip() or None
    dispute.resolved_at = datetime.now(timezone.utc)
    machine = db.get(Machine, booking.machine_id)
    _sync_payout(db, booking, machine)
    db.commit()
    return _dispute_payload(dispute)


def _mark_thread_read(db: Session, booking_id, user_id) -> None:
    row = db.get(BookingThreadRead, (booking_id, user_id))
    now = datetime.now(timezone.utc)
    if row:
        row.last_read_at = now
    else:
        db.add(BookingThreadRead(booking_id=booking_id, user_id=user_id, last_read_at=now))


def _unread_count(db: Session, booking_id, user_id) -> int:
    read = db.get(BookingThreadRead, (booking_id, user_id))
    q = select(BookingMessage).where(
        BookingMessage.booking_id == booking_id,
        BookingMessage.sender_id != user_id,
    )
    if read:
        q = q.where(BookingMessage.created_at > read.last_read_at)
    return len(db.execute(q).scalars().all())


def _unread_counts(db: Session, booking_ids: list, user_id) -> dict:
    counts = {booking_id: 0 for booking_id in booking_ids}
    if not booking_ids:
        return counts
    reads = {
        row.booking_id: row.last_read_at
        for row in db.execute(
            select(BookingThreadRead).where(
                BookingThreadRead.user_id == user_id,
                BookingThreadRead.booking_id.in_(booking_ids),
            )
        ).scalars().all()
    }
    rows = db.execute(
        select(BookingMessage.booking_id, BookingMessage.created_at).where(
            BookingMessage.booking_id.in_(booking_ids),
            BookingMessage.sender_id != user_id,
        )
    ).all()
    for booking_id, created_at in rows:
        last_read = reads.get(booking_id)
        if last_read is None or created_at > last_read:
            counts[booking_id] = counts.get(booking_id, 0) + 1
    return counts


def _peer_last_read_at(db: Session, booking: Booking, user: User):
    if user.role == UserRole.CLIENT:
        machine = db.get(Machine, booking.machine_id)
        if not machine:
            return None
        reader_ids = db.execute(
            select(User.id).where(
                User.organization_id == machine.organization_id,
                User.role == UserRole.DISPATCHER,
            )
        ).scalars().all()
    else:
        reader_ids = [booking.client_id]
    if not reader_ids:
        return None
    reads = db.execute(
        select(BookingThreadRead.last_read_at).where(
            BookingThreadRead.booking_id == booking.id,
            BookingThreadRead.user_id.in_(reader_ids),
        )
    ).scalars().all()
    return max(reads) if reads else None


def _visible_bookings(db: Session, user: User) -> list[Booking]:
    q = select(Booking).join(Machine, Booking.machine_id == Machine.id)
    if user.role == UserRole.CLIENT:
        q = q.where(Booking.client_id == user.id)
    elif user.role == UserRole.DISPATCHER:
        if not user.organization_id:
            return []
        q = q.where(Machine.organization_id == user.organization_id)
    elif user.role != UserRole.ADMIN:
        return []
    return db.execute(q).scalars().unique().all()


@app.get("/threads/unread")
def threads_unread(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    bookings = _visible_bookings(db, current_user)
    counts = _unread_counts(db, [booking.id for booking in bookings], current_user.id)
    return {"unread": sum(counts.values())}


@app.get("/threads")
def list_threads(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    bookings = _visible_bookings(db, current_user)
    booking_ids = [booking.id for booking in bookings]
    if not booking_ids:
        return []
    messages = db.execute(
        select(BookingMessage)
        .where(BookingMessage.booking_id.in_(booking_ids))
        .order_by(BookingMessage.created_at.asc())
    ).scalars().all()
    last_by_booking = {}
    for message in messages:
        last_by_booking[message.booking_id] = message
    threaded = [booking for booking in bookings if booking.id in last_by_booking]
    if not threaded:
        return []
    machine_ids = {booking.machine_id for booking in threaded}
    machines = {
        machine.id: machine
        for machine in db.execute(
            select(Machine)
            .options(joinedload(Machine.organization))
            .where(Machine.id.in_(machine_ids))
        ).scalars().unique().all()
    }
    client_ids = {booking.client_id for booking in threaded}
    clients = {
        user.id: user
        for user in db.execute(select(User).where(User.id.in_(client_ids))).scalars().all()
    }
    disputes = {
        row.booking_id: row.status
        for row in db.execute(
            select(BookingDispute).where(BookingDispute.booking_id.in_([booking.id for booking in threaded]))
        ).scalars().all()
    }
    unread = _unread_counts(db, [booking.id for booking in threaded], current_user.id)
    result = []
    for booking in threaded:
        last = last_by_booking[booking.id]
        machine = machines.get(booking.machine_id)
        client = clients.get(booking.client_id)
        if current_user.role == UserRole.CLIENT:
            counterpart = machine.organization.name if machine and machine.organization else None
        else:
            counterpart = client.full_name if client else None
        result.append({
            "booking_id": str(booking.id),
            "machine_name": machine.name if machine else None,
            "counterpart": counterpart,
            "status": booking.status.value,
            "start_time": booking.start_time,
            "end_time": booking.end_time,
            "delivery_address": booking.delivery_address,
            "last_body": last.body,
            "last_at": last.created_at,
            "last_mine": last.sender_id == current_user.id,
            "unread_count": unread.get(booking.id, 0),
            "dispute_status": disputes.get(booking.id),
        })
    result.sort(key=lambda row: (row["unread_count"] == 0, -(row["last_at"].timestamp() if row["last_at"] else 0)))
    return result


@app.post("/machines")
def create_machine(
    payload: MachineCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor może dodawać maszyny do floty.")
    
    if not current_user.organization_id:
        raise HTTPException(
            status_code=400,
            detail="Konto bez organizacji wypożyczalni — zarejestruj vendor albo użyj konta z org.",
        )

    qual = db.execute(select(Qualification)).scalars().first()
    qual_id = qual.id if qual else 1
    udt_url = (payload.udt_document_url or "").strip()
    if udt_url and not (udt_url.startswith("https://") or udt_url.startswith("http://")):
        raise HTTPException(status_code=400, detail="Link dokumentu UDT musi zaczynać się od http:// albo https://.")
    
    machine = Machine(
        organization_id=current_user.organization_id,
        required_qualification_id=qual_id,
        name=payload.name,
        category=payload.category,
        daily_rate_net=payload.daily_rate_net,
        deposit_amount=payload.deposit_amount,
        transport_rate_per_km=payload.transport_rate_per_km,
        service_buffer_hours=payload.service_buffer_hours,
        image_url=payload.image_url,
        udt_valid_until=payload.udt_valid_until,
        udt_document_url=udt_url or None,
        is_published=payload.is_published if hasattr(payload, "is_published") else True,
    )
    db.add(machine)
    db.commit()
    db.refresh(machine)
    return {
        "id": str(machine.id),
        "name": machine.name,
        "message": f"Dodano maszynę {machine.name} do katalogu floty."
    }
    
@app.patch("/machines/{machine_id}")
def update_machine(
    machine_id: str,
    payload: MachineUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Brak uprawnień.")
    machine = db.get(Machine, machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    if current_user.role != UserRole.ADMIN and machine.organization_id != current_user.organization_id:
        raise HTTPException(status_code=403, detail="To nie jest maszyna Twojej floty.")
    data = payload.model_dump(exclude_unset=True)
    if "udt_document_url" in data:
        url = (data["udt_document_url"] or "").strip()
        if url and not (url.startswith("https://") or url.startswith("http://")):
            raise HTTPException(status_code=400, detail="Link dokumentu UDT musi zaczynać się od http:// albo https://.")
        data["udt_document_url"] = url or None
    for key, value in data.items():
        setattr(machine, key, value)
    db.commit()
    db.refresh(machine)
    return {"id": str(machine.id), "message": f"Zaktualizowano: {machine.name}."}


@app.delete("/machines/{machine_id}")
def delete_machine(
    machine_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Brak uprawnień.")
    machine = db.get(Machine, machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    if current_user.role != UserRole.ADMIN and machine.organization_id != current_user.organization_id:
        raise HTTPException(status_code=403, detail="To nie jest maszyna Twojej floty.")
    try:
        db.delete(machine)
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Nie można usunąć — maszyna ma historię rezerwacji/blokad. Najpierw wycofaj z katalogu (odpublikuj).",
        )
    return {"message": f"Usunięto maszynę {machine.name}."}


@app.get("/org/me")
def get_my_org(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor.")
    if not current_user.organization_id:
        raise HTTPException(status_code=400, detail="Brak organizacji.")
    org = db.get(Organization, current_user.organization_id)
    if not org:
        raise HTTPException(status_code=404, detail="Nie znaleziono organizacji.")
    return {
        "id": str(org.id),
        "name": org.name,
        "tax_id": org.tax_id,
        "bank_account": org.bank_account,
        "base_lat": float(org.base_lat) if org.base_lat is not None else None,
        "base_lng": float(org.base_lng) if org.base_lng is not None else None,
        "oc_valid_until": org.oc_valid_until.isoformat() if org.oc_valid_until else None,
        "oc_policy_url": org.oc_policy_url,
    }


@app.patch("/org/me")
def update_my_org(
    payload: OrganizationUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor.")
    if not current_user.organization_id:
        raise HTTPException(status_code=400, detail="Brak organizacji.")
    org = db.get(Organization, current_user.organization_id)
    if not org:
        raise HTTPException(status_code=404, detail="Nie znaleziono organizacji.")
    data = payload.model_dump(exclude_unset=True)
    if "bank_account" in data and data["bank_account"]:
        iban = data["bank_account"].replace(" ", "").upper()
        if not iban.startswith("PL") or len(iban) != 28:
            raise HTTPException(status_code=400, detail="IBAN PL: PL + 26 cyfr (bez spacji).")
        data["bank_account"] = iban
    if "base_lat" in data or "base_lng" in data:
        lat = data.get("base_lat", org.base_lat)
        lng = data.get("base_lng", org.base_lng)
        if lat is None or lng is None:
            raise HTTPException(status_code=400, detail="Podaj szerokość i długość bazy.")
        lat_f = float(lat)
        lng_f = float(lng)
        if not (49.0 <= lat_f <= 55.0 and 14.0 <= lng_f <= 24.5):
            raise HTTPException(status_code=400, detail="Współrzędne bazy muszą być w Polsce.")
        data["base_lat"] = Decimal(str(lat_f))
        data["base_lng"] = Decimal(str(lng_f))
    if "oc_policy_url" in data:
        url = (data["oc_policy_url"] or "").strip()
        if url and not (url.startswith("https://") or url.startswith("http://")):
            raise HTTPException(status_code=400, detail="Link polisy OC musi zaczynać się od http:// albo https://.")
        data["oc_policy_url"] = url or None
    for key, value in data.items():
        setattr(org, key, value)
    db.commit()
    db.refresh(org)
    return {
        "id": str(org.id),
        "name": org.name,
        "tax_id": org.tax_id,
        "bank_account": org.bank_account,
        "base_lat": float(org.base_lat) if org.base_lat is not None else None,
        "base_lng": float(org.base_lng) if org.base_lng is not None else None,
        "oc_valid_until": org.oc_valid_until.isoformat() if org.oc_valid_until else None,
        "oc_policy_url": org.oc_policy_url,
        "message": "Zapisano dane organizacji.",
    }
    

@app.patch("/bookings/{booking_id}/extension-payment")
def update_extension_payment(
    booking_id: UUID,
    payload: ExtensionPaymentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    pay = _open_extension_payment(db, booking.id)
    if not pay:
        raise HTTPException(status_code=404, detail="Brak otwartej dopłaty za przedłużenie.")

    new_status = (payload.status or "").strip().upper()
    if new_status not in ("REPORTED", "CONFIRMED"):
        raise HTTPException(status_code=400, detail="Status dopłaty: REPORTED albo CONFIRMED.")

    is_client = current_user.role == UserRole.CLIENT and booking.client_id == current_user.id
    is_staff = current_user.role in (UserRole.DISPATCHER, UserRole.ADMIN)

    if is_client:
        if new_status != "REPORTED":
            raise HTTPException(status_code=403, detail="Klient może tylko zgłosić przelew dopłaty.")
        if pay.status not in ("DUE", "REPORTED"):
            raise HTTPException(status_code=409, detail="Dopłata jest już potwierdzona.")
        pay.status = "REPORTED"
        pay.reported_at = datetime.now(WARSAW)
    elif is_staff:
        _assert_machine_scope(current_user, machine)
        pay.status = new_status
        if new_status == "REPORTED":
            pay.reported_at = datetime.now(WARSAW)
        if new_status == "CONFIRMED":
            pay.confirmed_at = datetime.now(WARSAW)
    else:
        raise HTTPException(status_code=403, detail="Brak uprawnień do dopłaty.")
    if new_status == "CONFIRMED":
        _ensure_invoice_draft(db, booking, machine)
        _sync_payout(db, booking, machine)
        
    db.commit()
    db.refresh(pay)
    return {
        "id": str(booking.id),
        **_extension_fields(db, booking),
        **_payment_fields(booking, machine),
    }
    

@app.patch("/bookings/{booking_id}/deposit-settlement")
def update_deposit_settlement(
    booking_id: UUID,
    payload: DepositSettlementUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Tylko dyspozytor rozlicza kaucję.")

    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    _assert_machine_scope(current_user, machine)

    if booking.status not in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=409,
            detail="Zwrot lub hold kaucji dopiero po zakończeniu albo anulowaniu.",
        )
    if booking.payment_status != PaymentStatus.DEPOSIT_CONFIRMED:
        raise HTTPException(status_code=409, detail="Kaucja nie była potwierdzona — brak zwrotu.")
    if _settlement_payment(db, booking.id):
        raise HTTPException(status_code=409, detail="Kaucja jest już rozliczona.")

    action = (payload.action or "").strip().upper()
    deposit = Decimal(str(booking.deposit_paid or machine.deposit_amount or 0)).quantize(Decimal("0.01"))
    if deposit <= Decimal("0.00"):
        raise HTTPException(status_code=409, detail="Brak wpłaconej kaucji do rozliczenia.")

    if action == "REFUND":
        db.add(
            Payment(
                booking_id=booking.id,
                organization_id=machine.organization_id,
                payer_user_id=booking.client_id,
                kind="REFUND",
                method="BANK_TRANSFER",
                amount_net=deposit,
                amount_gross=deposit,
                currency="PLN",
                status="REFUNDED",
                external_ref=f"DIGVO-REF-{str(booking.id)[:8].upper()}",
                confirmed_at=datetime.now(WARSAW),
            )
        )
    elif action == "HOLD":
        hold = payload.hold_amount_net
        if hold is None:
            hold = deposit
        hold = Decimal(str(hold)).quantize(Decimal("0.01"))
        if hold <= Decimal("0.00") or hold > deposit:
            raise HTTPException(status_code=400, detail="Kwota hold musi być > 0 i nie większa niż kaucja.")
        db.add(
            Payment(
                booking_id=booking.id,
                organization_id=machine.organization_id,
                payer_user_id=booking.client_id,
                kind="DAMAGE",
                method="BANK_TRANSFER",
                amount_net=hold,
                amount_gross=hold,
                currency="PLN",
                status="HELD",
                external_ref=f"DIGVO-HOLD-{str(booking.id)[:8].upper()}",
                confirmed_at=datetime.now(WARSAW),
            )
        )
        remainder = (deposit - hold).quantize(Decimal("0.01"))
        if remainder > Decimal("0.00"):
            db.add(
                Payment(
                    booking_id=booking.id,
                    organization_id=machine.organization_id,
                    payer_user_id=booking.client_id,
                    kind="REFUND",
                    method="BANK_TRANSFER",
                    amount_net=remainder,
                    amount_gross=remainder,
                    currency="PLN",
                    status="REFUNDED",
                    external_ref=f"DIGVO-REF-{str(booking.id)[:8].upper()}",
                    confirmed_at=datetime.now(WARSAW),
                )
            )
    else:
        raise HTTPException(status_code=400, detail="Akcja: REFUND albo HOLD.")

    db.commit()
    db.refresh(booking)
    return {
        "id": str(booking.id),
        **_payment_fields(booking, machine),
        **_settlement_fields(db, booking),
    }
    

@app.patch("/bookings/{booking_id}/rental-payment")
def update_rental_payment(
    booking_id: UUID,
    payload: RentalPaymentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    if booking.status == BookingStatus.CANCELLED:
        raise HTTPException(status_code=409, detail="Anulowane zlecenie — brak opłaty najmu.")
    if booking.status == BookingStatus.PENDING:
        raise HTTPException(status_code=409, detail="Rezerwacja czeka na akceptację wypożyczalni.")

    pay = _ensure_rental_payment(db, booking, machine)
    new_status = (payload.status or "").strip().upper()
    if new_status not in ("REPORTED", "CONFIRMED"):
        raise HTTPException(status_code=400, detail="Status najmu: REPORTED albo CONFIRMED.")

    is_client = current_user.role == UserRole.CLIENT and booking.client_id == current_user.id
    is_staff = current_user.role in (UserRole.DISPATCHER, UserRole.ADMIN)

    if is_client:
        if new_status != "REPORTED":
            raise HTTPException(status_code=403, detail="Klient może tylko zgłosić przelew najmu.")
        if pay.status == "CONFIRMED":
            raise HTTPException(status_code=409, detail="Najem jest już potwierdzony.")
        pay.status = "REPORTED"
        pay.reported_at = datetime.now(WARSAW)
    elif is_staff:
        _assert_machine_scope(current_user, machine)
        pay.status = new_status
        if new_status == "REPORTED":
            pay.reported_at = datetime.now(WARSAW)
        if new_status == "CONFIRMED":
            pay.confirmed_at = datetime.now(WARSAW)
    else:
        raise HTTPException(status_code=403, detail="Brak uprawnień do opłaty najmu.")
    if new_status == "CONFIRMED":
        _ensure_invoice_draft(db, booking, machine)
        _sync_payout(db, booking, machine)
        
    db.commit()
    db.refresh(pay)
    return {
        "id": str(booking.id),
        **_rental_fields(db, booking),
        **_payment_fields(booking, machine),
    }


@app.patch("/bookings/{booking_id}/invoice-issue")
def issue_booking_invoice(
    booking_id: UUID,
    payload: InvoiceKsefUpdate | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="FV oznacza wypożyczalnia.")
    _assert_machine_scope(current_user, machine)

    inv = _ensure_invoice_draft(db, booking, machine)
    if not inv:
        raise HTTPException(status_code=409, detail="Najem nie jest potwierdzony — brak szkicu FV.")
    if inv.status == "ISSUED":
        raise HTTPException(status_code=409, detail="FV jest już oznaczona jako wystawiona.")
    if inv.status not in ("DRAFT", "CORRECTED"):
        raise HTTPException(status_code=409, detail="FV można oznaczyć tylko ze szkicu albo korekty.")
    ksef_number = _clean_ksef_number(payload.ksef_number if payload else None)
    inv.status = "ISSUED"
    inv.issued_at = datetime.now(WARSAW)
    if ksef_number:
        inv.ksef_number = ksef_number
    db.commit()
    db.refresh(inv)

    client = db.get(User, booking.client_id)
    if client and client.email:
        client_org = db.get(Organization, client.organization_id) if client.organization_id else None
        pdf_bytes = generate_invoice_pdf(
            number=inv.number,
            status=inv.status,
            amount_net=inv.amount_net,
            amount_gross=inv.amount_gross,
            issuer_name=inv.issuer_name,
            issuer_tax_id=inv.issuer_tax_id,
            buyer_name=client_org.name if client_org else client.full_name,
            buyer_tax_id=client_org.tax_id if client_org else None,
            machine_name=machine.name,
            booking_id=str(booking.id),
            ksef_number=inv.ksef_number,
        )
        send_invoice_notice(
            to_email=client.email,
            booking_id=str(booking.id),
            machine_name=machine.name,
            invoice_number=inv.number,
            amount_net=str(inv.amount_net),
            pdf_bytes=pdf_bytes,
            ksef_number=inv.ksef_number,
        )

    return {
        "id": str(booking.id),
        **_invoice_fields(db, booking, machine),
    }


@app.patch("/bookings/{booking_id}/invoice-ksef")
def save_invoice_ksef(
    booking_id: UUID,
    payload: InvoiceKsefUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Numer KSeF zapisuje wypożyczalnia.")
    _assert_machine_scope(current_user, machine)
    inv = _invoice_for_booking(db, booking.id)
    if not inv or inv.status != "ISSUED":
        raise HTTPException(status_code=409, detail="Numer KSeF można zapisać tylko przy wystawionej FV.")
    ksef_number = _clean_ksef_number(payload.ksef_number)
    if not ksef_number:
        raise HTTPException(status_code=400, detail="Podaj numer KSeF.")
    inv.ksef_number = ksef_number
    db.commit()
    return {
        "id": str(booking.id),
        **_invoice_fields(db, booking, machine),
    }
    
    
@app.get("/payments/config")
def payments_config():
    stripe_on = _stripe_enabled()
    return {"sandbox": _sandbox_pay_enabled() and not stripe_on, "stripe": stripe_on}


@app.post("/bookings/{booking_id}/online-checkout")
def start_online_checkout(
    booking_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    booking = db.get(Booking, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Nie znaleziono rezerwacji.")
    if current_user.role != UserRole.CLIENT or booking.client_id != current_user.id:
        raise HTTPException(status_code=403, detail="Płatność online składa klient.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    lines = _online_open_lines(db, booking, machine)
    if booking.status == BookingStatus.PENDING:
        raise HTTPException(status_code=409, detail="Rezerwacja czeka na akceptację wypożyczalni.")
    if not lines:
        raise HTTPException(status_code=409, detail="Brak otwartych kwot do zapłaty.")
    frontend = (os.getenv("FRONTEND_URL") or "http://localhost:3000").rstrip("/")

    if _stripe_enabled():
        try:
            session = _stripe_client().v1.checkout.sessions.create(
                params={
                    "mode": "payment",
                    "locale": "pl",
                    "client_reference_id": str(booking.id),
                    "customer_email": current_user.email,
                    "success_url": f"{frontend}/platnosc-stripe?session_id={{CHECKOUT_SESSION_ID}}",
                    "cancel_url": f"{frontend}/moje-rezerwacje",
                    "metadata": {
                        "booking_id": str(booking.id),
                        "user_id": str(current_user.id),
                        "amount_grosze": str(_lines_grosze(lines)),
                    },
                    "line_items": [
                        {
                            "quantity": 1,
                            "price_data": {
                                "currency": "pln",
                                "unit_amount": int((Decimal(str(line["amount_net"])) * Decimal("100")).quantize(Decimal("1"))),
                                "product_data": {"name": f"{line['label']} · {machine.name}"},
                            },
                        }
                        for line in lines
                    ],
                }
            )
        except Exception:
            raise HTTPException(status_code=502, detail="Stripe nie utworzył płatności.")
        return {"checkout_url": session.url, "lines": lines}

    token = _online_token(current_user.id, booking.id)
    return {
        "checkout_url": f"{frontend}/platnosc-testowa?token={token}",
        "lines": lines,
    }


@app.get("/payments/sandbox/preview")
def sandbox_pay_preview(token: str, db: Session = Depends(get_db)):
    if not _sandbox_pay_enabled():
        raise HTTPException(status_code=404, detail="Płatność testowa jest wyłączona.")
    user_id, booking_id = _read_online_token(token)
    booking = db.get(Booking, booking_id)
    if not booking or booking.client_id != user_id:
        raise HTTPException(status_code=404, detail="Nie znaleziono płatności.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")
    lines = _online_open_lines(db, booking, machine)
    total = sum(Decimal(str(line["amount_net"])) for line in lines)
    return {
        "booking_id": str(booking.id),
        "machine_name": machine.name,
        "lines": lines,
        "amount_net": float(total.quantize(Decimal("0.01"))),
    }


@app.post("/payments/sandbox/confirm")
def sandbox_pay_confirm(
    payload: OnlinePayConfirm,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _sandbox_pay_enabled():
        raise HTTPException(status_code=404, detail="Płatność testowa jest wyłączona.")
    method = (payload.method or "").strip().upper()
    if method not in ("CARD", "BLIK"):
        raise HTTPException(status_code=400, detail="Metoda: CARD albo BLIK.")
    user_id, booking_id = _read_online_token(payload.token)
    if current_user.id != user_id:
        raise HTTPException(status_code=403, detail="Ta płatność należy do innego konta.")
    booking = db.get(Booking, booking_id)
    if not booking or booking.client_id != current_user.id:
        raise HTTPException(status_code=404, detail="Nie znaleziono płatności.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    lines = _online_open_lines(db, booking, machine)
    if not lines:
        return {"id": str(booking.id), "status": "already_paid"}

    now = datetime.now(WARSAW)
    kinds = {line["kind"] for line in lines}
    if "DEPOSIT" in kinds:
        booking.payment_status = PaymentStatus.DEPOSIT_CONFIRMED
        booking.deposit_paid = machine.deposit_amount
    if "RENTAL" in kinds:
        pay = _ensure_rental_payment(db, booking, machine)
        pay.status = "CONFIRMED"
        pay.method = method
        pay.confirmed_at = now
        if not pay.reported_at:
            pay.reported_at = now
    if "EXTENSION" in kinds:
        pay = _open_extension_payment(db, booking.id)
        if pay:
            pay.status = "CONFIRMED"
            pay.method = method
            pay.confirmed_at = now
            if not pay.reported_at:
                pay.reported_at = now
    if "RENTAL" in kinds or "EXTENSION" in kinds:
        _ensure_invoice_draft(db, booking, machine)
        _sync_payout(db, booking, machine)

    db.commit()
    return {
        "id": str(booking.id),
        "status": "paid",
        **_payment_fields(booking, machine),
        **_rental_fields(db, booking),
        **_extension_fields(db, booking),
        **_invoice_fields(db, booking, machine),
    }
    

@app.post("/payments/stripe/confirm")
def stripe_pay_confirm(
    payload: StripePayConfirm,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not _stripe_enabled():
        raise HTTPException(status_code=404, detail="Stripe nie jest podłączony.")
    session_id = (payload.session_id or "").strip()
    if not session_id.startswith("cs_"):
        raise HTTPException(status_code=400, detail="Brak sesji Stripe.")
    try:
        session = _stripe_client().v1.checkout.sessions.retrieve(session_id)
    except Exception:
        raise HTTPException(status_code=502, detail="Nie udało się sprawdzić płatności Stripe.")

    meta = session.metadata.to_dict() if session.metadata else {}
    if str(meta.get("user_id") or "") != str(current_user.id):
        raise HTTPException(status_code=403, detail="Ta płatność należy do innego konta.")
    booking = db.get(Booking, UUID(str(meta.get("booking_id"))))
    if not booking or booking.client_id != current_user.id:
        raise HTTPException(status_code=404, detail="Nie znaleziono płatności.")
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        raise HTTPException(status_code=404, detail="Nie znaleziono maszyny.")

    lines = _online_open_lines(db, booking, machine)
    if not lines:
        return {"id": str(booking.id), "status": "already_paid"}
    if session.payment_status != "paid":
        raise HTTPException(status_code=409, detail="Stripe nie potwierdził jeszcze płatności.")
    if int(session.amount_total or 0) != _lines_grosze(lines):
        raise HTTPException(status_code=409, detail="Kwota Stripe nie zgadza się z otwartą płatnością.")

    _apply_online_payment(db, booking, machine, "CARD")
    db.commit()
    return {
        "id": str(booking.id),
        "status": "paid",
        **_payment_fields(booking, machine),
        **_rental_fields(db, booking),
        **_extension_fields(db, booking),
        **_invoice_fields(db, booking, machine),
    }
    
    
@app.post("/payments/stripe/webhook")
async def stripe_webhook(request: Request, db: Session = Depends(get_db)):
    secret = (os.getenv("STRIPE_WEBHOOK_SECRET") or "").strip()
    if not _stripe_enabled() or not secret:
        raise HTTPException(status_code=503, detail="Webhook Stripe nie jest skonfigurowany.")

    payload = await request.body()
    signature = request.headers.get("stripe-signature") or ""
    try:
        event = _stripe_client().construct_event(payload, signature, secret)
    except Exception:
        raise HTTPException(status_code=400, detail="Nieprawidłowy webhook Stripe.")

    if event.type not in ("checkout.session.completed", "checkout.session.async_payment_succeeded"):
        return {"received": True}

    session = event.data.object
    if getattr(session, "payment_status", None) != "paid":
        return {"received": True}

    meta = session.metadata.to_dict() if session.metadata else {}
    booking_id = meta.get("booking_id")
    if not booking_id:
        return {"received": True}

    booking = db.get(Booking, UUID(str(booking_id)))
    if not booking:
        return {"received": True}
    machine = db.get(Machine, booking.machine_id)
    if not machine:
        return {"received": True}

    lines = _online_open_lines(db, booking, machine)
    if not lines:
        return {"received": True}
    if int(getattr(session, "amount_total", 0) or 0) != _lines_grosze(lines):
        raise HTTPException(status_code=409, detail="Kwota Stripe nie zgadza się z otwartą płatnością.")

    _apply_online_payment(db, booking, machine, "CARD")
    db.commit()
    return {"received": True}


@app.get("/payouts")
def list_payouts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (UserRole.DISPATCHER, UserRole.ADMIN):
        raise HTTPException(status_code=403, detail="Rozliczenia widzi dyspozytor albo admin.")

    q = select(Booking)
    if current_user.role == UserRole.DISPATCHER:
        if not current_user.organization_id:
            raise HTTPException(status_code=400, detail="Brak organizacji.")
        machine_ids = db.execute(
            select(Machine.id).where(Machine.organization_id == current_user.organization_id)
        ).scalars().all()
        if not machine_ids:
            return []
        q = q.where(Booking.machine_id.in_(machine_ids))

    bookings = db.execute(q).scalars().all()
    for booking in bookings:
        machine = db.get(Machine, booking.machine_id)
        _sync_payout(db, booking, machine)
    db.commit()

    payout_q = select(Payout).order_by(Payout.created_at.desc())
    if current_user.role == UserRole.DISPATCHER:
        payout_q = payout_q.where(Payout.organization_id == current_user.organization_id)
    payouts = db.execute(payout_q).scalars().all()
    return [_payout_payload(db, payout) for payout in payouts]


@app.patch("/payouts/{payout_id}/settle")
def settle_payout(
    payout_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.ADMIN:
        raise HTTPException(status_code=403, detail="Rozliczenie oznacza admin Digvo.")
    payout = db.get(Payout, payout_id)
    if not payout:
        raise HTTPException(status_code=404, detail="Nie znaleziono rozliczenia.")
    booking = db.get(Booking, payout.booking_id)
    machine = db.get(Machine, booking.machine_id) if booking else None
    if booking:
        _sync_payout(db, booking, machine)
        db.flush()
        payout = db.get(Payout, payout_id)
    if not payout or payout.status != "PENDING":
        raise HTTPException(
            status_code=409,
            detail="Rozliczyć można tylko pozycję oczekującą po zakończeniu najmu.",
        )
    payout.status = "SETTLED"
    payout.settled_at = datetime.now(WARSAW)
    payout.settled_by = current_user.id
    db.commit()
    db.refresh(payout)
    return _payout_payload(db, payout)