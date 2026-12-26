export interface Machine {
  id: string;
  organization_id?: string;
  organization_name?: string;
  base_lat?: number | null;
  base_lng?: number | null;
  name: string;
  category: string;
  daily_rate_net: number;
  deposit_amount: number;
  transport_rate_per_km: number;
  service_buffer_hours: number;
  udt_valid_until?: string | null;
  udt_document_url?: string | null;
  image_url?: string | null;
  is_published?: boolean;
}

export interface BookingQuote {
  hours: number;
  days: number;
  machine_cost: number;
  operator_cost: number;
  operator_hourly_rate: number | null;
  transport_cost: number;
  distance_km_one_way: number | null;
  transport_buffer_hours: number | null;
  total_net: number;
  total_gross: number;
  deposit_amount: number;
  available: boolean;
  unavailable_reason: string | null;
  assigned_operator_name: string | null;
  operator_selection_score: number | null;
  operator_week_load_hours: number | null;
}

export interface SitePreset {
  id: string;
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export interface Protocol {
  protocol_type: "PICKUP" | "RETURN";
  engine_hours_reading: number;
  created_at: string;
}

export interface Booking {
  id: string;
  client_id: string;
  machine_id: string;
  operator_id: string | null;
  operator_name: string | null;
  start_time: string;
  end_time: string;
  delivery_address: string | null;
  total_price_net: number;
  status: string;
  payment_status?: string;
  deposit_paid?: number;
  deposit_required?: number;
  protocols: Protocol[];
  machine_name?: string | null;
  machine_category?: string | null;
  organization_name?: string | null;
  image_url?: string | null;
  deposit_payee?: string | null;
  deposit_iban?: string | null;
  deposit_transfer_title?: string | null;
  client_name?: string | null;
  client_email?: string | null;
  client_phone?: string | null;
  extension_due_net?: number;
  extension_status?: string | null;
  extension_transfer_title?: string | null;
  deposit_settlement?: string | null;
  deposit_hold_net?: number;
  deposit_refund_net?: number;
  rental_due_net?: number;
  rental_status?: string | null;
  rental_transfer_title?: string | null;
  invoice_number?: string | null;
  invoice_status?: string | null;
  invoice_amount_net?: number;
  invoice_issuer?: string | null;
  invoice_ksef_number?: string | null;
  review_rating?: number | null;
  review_comment?: string | null;
  dispute_status?: string | null;
  unread_count?: number;
}

export interface UnavailabilityBlock {
  id: string;
  machine_id: string;
  start_time: string;
  end_time: string;
  reason: string;
}

export interface AuthUser {
  token: string;
  full_name: string;
  role: "CLIENT" | "DISPATCHER" | "OPERATOR" | "ADMIN";
  organization_id?: string | null;
}

export interface VendorInfo {
  id: string;
  name: string;
  shortName: string;
  district: string;
  rating: string;
  badgeColor: string;
}