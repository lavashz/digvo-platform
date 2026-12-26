from datetime import datetime, date
from zoneinfo import ZoneInfo
from decimal import Decimal
from uuid import UUID
from pydantic import BaseModel, Field, field_validator
from app.models import BookingStatus, BlockReason

WARSAW = ZoneInfo("Europe/Warsaw")


def ensure_warsaw(dt: datetime) -> datetime:
    """Naiwna data z frontu = czas ścienny PL; aware → przelicz na Warsaw."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=WARSAW)
    return dt.astimezone(WARSAW)


class BookingCreate(BaseModel):
    machine_id: UUID
    start_time: datetime
    end_time: datetime
    with_operator: bool = True
    with_transport: bool = False
    delivery_address: str | None = Field(default=None, example="ul. Fordońska 40, Bydgoszcz")
    delivery_lat: Decimal | None = Field(default=Decimal("53.126000"))
    delivery_lng: Decimal | None = Field(default=Decimal("18.045000"))
    has_damage_waiver: bool = False
    
    @field_validator("start_time", "end_time", mode="after")
    @classmethod
    def localize_booking_times(cls, v: datetime) -> datetime:
        return ensure_warsaw(v)


class BookingResponse(BaseModel):
    id: UUID
    machine_id: UUID
    operator_id: UUID | None
    start_time: datetime
    end_time: datetime
    with_operator: bool
    with_transport: bool
    delivery_address: str | None
    total_price_net: Decimal
    deposit_amount: Decimal
    status: str

    class Config:
        from_attributes = True
        

class BookingQuoteResponse(BaseModel):
    hours: float
    days: int
    machine_cost: Decimal
    operator_cost: Decimal
    operator_hourly_rate: Decimal | None = None
    transport_cost: Decimal
    distance_km_one_way: float | None = None
    transport_buffer_hours: float | None = None
    total_net: Decimal
    total_gross: Decimal
    deposit_amount: Decimal
    available: bool = True
    unavailable_reason: str | None = None
    assigned_operator_name: str | None = None
    operator_selection_score: float | None = None
    operator_week_load_hours: float | None = None


class BookingStatusUpdate(BaseModel):
    status: BookingStatus
    
    
class BookingScheduleUpdate(BaseModel):
    start_time: datetime
    end_time: datetime
    machine_id: UUID | None = None

    @field_validator("start_time", "end_time", mode="after")
    @classmethod
    def localize_schedule_times(cls, v: datetime) -> datetime:
        return ensure_warsaw(v)


class HandoverCreate(BaseModel):
    protocol_type: str = Field(..., pattern="^(PICKUP|RETURN)$", example="PICKUP")
    engine_hours_reading: Decimal = Field(..., ge=0, example=1450.5)
    notes: str | None = Field(default=None, example="Maszyna zatankowana do pełna, brak uszkodzeń.")
    photo_data_url: str | None = Field(default=None, max_length=900_000)
    signature_data_url: str | None = Field(default=None, max_length=400_000)


class BlockCreate(BaseModel):
    machine_id: UUID
    start_time: datetime
    end_time: datetime
    reason: BlockReason = BlockReason.MAINTENANCE

    @field_validator("start_time", "end_time", mode="after")
    @classmethod
    def localize_block_times(cls, v: datetime) -> datetime:
        return ensure_warsaw(v)

    @field_validator("reason", mode="before")
    @classmethod
    def normalize_reason(cls, v):
        if isinstance(v, str):
            for member in BlockReason:
                if v.lower() == member.value.lower() or v.upper() == member.name.upper():
                    return member
        return v

class LoginRequest(BaseModel):
    email: str
    password: str


class MachineCreate(BaseModel):
    name: str
    category: str
    daily_rate_net: Decimal
    deposit_amount: Decimal
    transport_rate_per_km: Decimal = Decimal("14.00")
    service_buffer_hours: int = 2
    image_url: str | None = Field(default=None, max_length=900_000)
    is_published: bool = True
    udt_valid_until: date | None = None
    udt_document_url: str | None = Field(default=None, max_length=512)
    
    
class MachineUpdate(BaseModel):
    name: str | None = None
    category: str | None = None
    daily_rate_net: Decimal | None = None
    deposit_amount: Decimal | None = None
    transport_rate_per_km: Decimal | None = None
    service_buffer_hours: int | None = None
    image_url: str | None = Field(default=None, max_length=900_000)
    is_published: bool | None = None
    udt_valid_until: date | None = None
    udt_document_url: str | None = Field(default=None, max_length=512)
    

class RegisterRequest(BaseModel):
    email: str
    password: str = Field(min_length=6)
    full_name: str = Field(min_length=2, max_length=255)
    phone: str = Field(min_length=6, max_length=32)
    nip: str | None = Field(default=None, max_length=32)


class NipLookupResponse(BaseModel):
    ok: bool
    nip: str
    name: str | None = None
    address: str | None = None
    status_vat: str | None = None
    error: str | None = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: UUID
    full_name: str
    role: str
    organization_id: UUID | None = None
    
    
class VendorRegisterRequest(BaseModel):
    email: str
    password: str = Field(min_length=6)
    full_name: str = Field(min_length=2, max_length=255)
    phone: str = Field(min_length=6, max_length=32)
    nip: str = Field(min_length=10, max_length=32)
    

class BookingPaymentUpdate(BaseModel):
    payment_status: str  # AWAITING_TRANSFER | TRANSFER_REPORTED | DEPOSIT_CONFIRMED
    

class OrganizationUpdate(BaseModel):
    bank_account: str | None = Field(default=None, max_length=34)
    name: str | None = Field(default=None, min_length=2, max_length=255)
    base_lat: Decimal | None = None
    base_lng: Decimal | None = None
    oc_valid_until: date | None = None
    oc_policy_url: str | None = Field(default=None, max_length=512)
    

class ExtensionPaymentUpdate(BaseModel):
    status: str  # REPORTED | CONFIRMED
    

class DepositSettlementUpdate(BaseModel):
    action: str  # REFUND | HOLD
    hold_amount_net: Decimal | None = None
    
    
class RentalPaymentUpdate(BaseModel):
    status: str  # REPORTED | CONFIRMED
    
    
class OnlinePayConfirm(BaseModel):
    token: str
    method: str  # CARD | BLIK
    

class StripePayConfirm(BaseModel):
    session_id: str
    
    
class ReviewCreate(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=500)


class MessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=1000)


class DisputeOpen(BaseModel):
    reason: str
    details: str | None = Field(default=None, max_length=500)

    @field_validator("reason")
    @classmethod
    def reason_ok(cls, v: str) -> str:
        if v not in {"DAMAGE", "DELAY", "PAYMENT", "OTHER"}:
            raise ValueError("Nieznany powód sporu.")
        return v


class DisputeResolve(BaseModel):
    resolution: str | None = Field(default=None, max_length=500)
    

class InvoiceKsefUpdate(BaseModel):
    ksef_number: str | None = Field(default=None, max_length=64)


class ProfileUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=255)
    phone: str | None = Field(default=None, min_length=6, max_length=32)


class PasswordChange(BaseModel):
    current_password: str
    new_password: str = Field(min_length=6)


class PasswordConfirm(BaseModel):
    token: str


class PasswordForgot(BaseModel):
    email: str


class PasswordReset(BaseModel):
    token: str
    new_password: str = Field(min_length=6)