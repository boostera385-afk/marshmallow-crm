import type { Json } from "@/integrations/supabase/types";
import type { PaymentMethod } from "@/lib/payment-methods";
export type AppRole = 'admin' | 'processor' | 'customer_service' | 'opr' | 'cs_admin' | 'opr_admin';

export type CsTag = 'confirmation_sent' | 'waiting_schedule_confirmation' | 'booked' | 'ready_to_schedule' | 'incomplete_details';

export const CS_TAG_LABELS: Record<CsTag, string> = {
  confirmation_sent: 'Customer Require New Schedule',
  waiting_schedule_confirmation: 'Waiting for CX for schedule confirmation',
  booked: 'Booked',
  ready_to_schedule: 'Ready to schedule',
  incomplete_details: 'Incomplete details',
};

export type LeadStatus =
  | 'waiting_complete_details'
  | 'urgent_job'
  | 'quote_sent_waiting'
  | 'post_visit_quote_sent_waiting'
  | 'quote_approved_awaiting'
  | 'post_visit_confirmation'
  | 'activate_customer'
  | 'quote_sent_need_follow_up'
  | 'needs_quote'
  | 'tech_making_quote'
  | 'quote_change'
  | 'waiting_customer_response'
  | 'need_tech'
  | 'scheduled'
  | 'tech_conversate_cx'
  | 'job_in_progress'
  | 'needs_reschedule'
  | 'job_done'
  | 'payment_pending'
  | 'cancellation_requested'
  | 'cancelled'
  | 'paid'
  | 'partial_paid'
  | 'payment_requested'
  | 'scammed'
  | 'pending_to_send'
  | 'quote_updated';

export const LEAD_STATUS_CONFIG: Record<LeadStatus, { label: string }> = {
  waiting_complete_details: { label: 'Waiting Complete Details' },
  urgent_job: { label: 'Urgent Job' },
  quote_sent_waiting: { label: 'Quote Sent - Waiting' },
  post_visit_quote_sent_waiting: { label: 'Post Visit-Quote Sent-Waiting' },
  quote_approved_awaiting: { label: 'Quote Approved – Awaiting' },
  post_visit_confirmation: { label: 'Post Visit Confirmation' },
  activate_customer: { label: 'Activate Customer' },
  quote_sent_need_follow_up: { label: 'Quote Sent - Need Follow Up' },
  needs_quote: { label: 'Needs Quote' },
  tech_making_quote: { label: 'Tech Making Quote' },
  quote_change: { label: 'Quote Change' },
  waiting_customer_response: { label: 'Waiting Customer Response' },
  need_tech: { label: 'Need Tech' },
  scheduled: { label: 'Scheduled' },
  tech_conversate_cx: { label: 'Tech Conversate Cx' },
  job_in_progress: { label: 'Job in Progress' },
  needs_reschedule: { label: 'Needs Reschedule' },
  job_done: { label: 'Job Done' },
  payment_pending: { label: 'Payment Pending' },
  cancellation_requested: { label: 'Cancellation Pending' },
  cancelled: { label: 'Cancelled' },
  paid: { label: 'Paid' },
  partial_paid: { label: 'Partial Paid' },
  payment_requested: { label: 'Paid Approval Pending' },
  scammed: { label: 'Scammed' },
  pending_to_send: { label: 'Pending to Send' },
  quote_updated: { label: 'Quote Updated' },
};

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  created_at: string;
  is_quotation_master?: boolean;
  can_manage_users?: boolean;
  opr_code?: string | null;
  can_view_tech_report?: boolean | null;
  /** CS-only grant that unlocks the manual "New Lead" button in the CRM. */
  can_add_manual_leads?: boolean | null;
  /** Processor-only grant to edit other users' notes in the Processor Notes thread. */
  can_edit_processor_notes?: boolean | null;
  /** Operators only: add OPR notes and edit their own. On unless explicitly false. */
  can_write_opr_notes?: boolean | null;
}

export interface UserRole {
  id: string;
  user_id: string;
  role: AppRole;
}

export interface Lead {
  id: string;
  job_id: string;
  status: LeadStatus;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  /** Optional second number. A lead needs a cell phone, a landline, or both. */
  customer_landline?: string | null;
  service_type: string;
  address: string;
  city: string;
  state: string;
  zip_code: string;
  /** Census-geocoded point used for map placement and technician coverage. */
  latitude?: number | null;
  longitude?: number | null;
  scheduled_date: string | null;
  scheduled_time_start: string | null;
  scheduled_time_end: string | null;
  expected_completion_date?: string | null;
  amount: number | null;
  created_by: string | null;
  quote_requested_by?: string | null;
  assigned_cs: string | null;
  last_edited_by: string | null;
  created_by_name?: string | null;
  last_edited_by_name?: string | null;
  last_edited_at: string | null;
  created_at: string;
  updated_at: string;
  /** When the lead was last flipped to urgent_job (drives Urgent Job ordering). */
  urgent_at?: string | null;
  // Payment fields
  payment_amount: number | null;
  payment_screenshot_url: string | null;
  /** How the technician paid; null when not recorded. Written only by the payment workflow. */
  payment_method?: PaymentMethod | null;
  // CS fields
  number_name: string | null;
  quote: string | null;
  service_details: string | null;
  customer_schedule_requirements: string | null;
  reference_name: string | null;
  // Processor fields
  tech_name: string | null;
  tech_number: string | null;
  /** "Customer #" in this technician's chat; counted per technician. Written only by save_tech_series(). */
  tech_series_number?: number | null;
  /** Saved schedule when the technician message was last copied; read it with readCopiedSchedule(). */
  tech_message_schedule?: Json | null;
  terms: 'free_estimate' | 'quoted' | 'diagnostic_service_call' | null;
  direction: 'incoming' | 'outgoing' | null;
  cs_tag?: CsTag | null;
  /** 'ai' when the current tag was set by the schedule confirmation AI. */
  cs_tag_source?: 'ai' | null;
  /** 'ai' when the current status was set by the AI Job in Progress check. */
  status_source?: 'ai' | null;
  booked_at?: string | null;
  half_address?: string | null;
  /** Server-computed "City, ST ZIP" (selected for Operators only; never street text). */
  location_label?: string | null;
  labor_amount: number | null;
  material_amount: number | null;
  for_you_amount: number | null;
  /** Diagnostic Fee, beside For You / For Us on every term (20261222000000). */
  diagnostic_fee_amount?: number | null;
  /** For You / For Us share of labor in percent, 0-100 (20261224000000). */
  for_you_labor_percent?: number | null;
  for_us_labor_percent?: number | null;
  /** For You / For Us share of the Diagnostic Fee in dollars (20261225000000). */
  for_you_diagnostic_amount?: number | null;
  for_us_diagnostic_amount?: number | null;
  for_us_amount: number | null;
  cancellation_reason?: string | null;
  source_url?: string | null;
  /** Active technicians near the job address. Derived in the database, never set by a user. */
  coverage_tech_count?: number | null;
  /** good = 10+, normal = 1-9, bad = 0, null when the address cannot be resolved. */
  coverage_level?: 'good' | 'normal' | 'bad' | null;
  coverage_area_label?: string | null;
  coverage_checked_at?: string | null;
  // Joined fields
  creator_name?: string;
  editor_name?: string;
  show_quote_to_opr?: boolean | null;
  /** Plain Operators only: half the labor, from get_operator_safe_leads(); their labor_amount is null. */
  operator_labor_amount?: number | null;
}


export type CancellationRequestStatus = 'pending' | 'approved' | 'rejected';

export interface LeadCancellationRequest {
  id: string;
  lead_id: string;
  previous_status: LeadStatus;
  requested_by: string | null;
  requested_by_name?: string | null;
  requested_by_role: AppRole;
  comment: string;
  proof: string | null;
  proof_image_path?: string | null;
  status: CancellationRequestStatus;
  reviewed_by: string | null;
  reviewed_by_name?: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
  updated_at: string;
  requester_name?: string | null;
  reviewer_name?: string | null;
  ai_reason_code?: string | null;
  ai_suggested_reason?: string | null;
  ai_suggested_at?: string | null;
  ai_reason_applied?: boolean | null;
}

export interface LeadUpdate {
  id: string;
  lead_id: string;
  author_id: string | null;
  author_name: string;
  author_role: AppRole;
  content: string;
  created_at: string;
}

export interface ActivityLog {
  id: string;
  user_id: string | null;
  user_name: string;
  action: string;
  target_type: string;
  target_id: string;
  details: string | null;
  created_at: string;
}

export interface NavigationPermission {
  id: string;
  user_id: string;
  nav_section: string;
  allowed: boolean;
}

export interface Notification {
  id: string;
  user_id: string;
  title: string;
  message: string;
  lead_id: string | null;
  read: boolean;
  created_at: string;
}

export interface StatusPermission {
  id: string;
  user_id: string;
  status: LeadStatus;
  allowed: boolean;
}

export interface LeadOperatorAssignment {
  id: string;
  lead_id: string;
  operator_user_id: string;
  assigned_by: string;
  assigned_by_name: string;
  created_at: string;
}

export interface UserNotepad {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
  updated_at: string;
}

