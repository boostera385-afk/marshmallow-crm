import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ServiceCombobox } from "@/components/service-combobox";
import {
  X,
  User,
  MapPin,
  Clock,
  MessageSquare,
  FileText,
  Check,
  AlertCircle,
  Pencil,
  Trash2,
  CalendarClock,
  Wrench,
  Sparkles,
  ShieldCheck,
  CalendarDays,
  Save,
  ExternalLink,
  UserPlus,
  MoreVertical,
  History,
} from "lucide-react";
import StatusBadge from "./StatusBadge";
import LeadCoverageBadge from "./LeadCoverageBadge";
import QuoTag from "./QuoTag";
import { geocodeAndPersistLeadAddress } from "@/lib/lead-address-geocoding";
import LeadStatusHistoryDialog from "./LeadStatusHistoryDialog";
import UrgentAICheckDialog from "./UrgentAICheckDialog";
import { showsUrgentCheck } from "@/lib/urgent-verification";
import LeadUpdatesSection from "./LeadUpdatesSection";
import { RecordedPaymentBox } from "@/components/payments/PaymentMethod";
import { TechMessageSummary } from "@/components/leads/TechSeries";
import { canSeeTechSeries } from "@/lib/tech-series";
import { recordedPayment, type PaymentMethod } from "@/lib/payment-methods";
import PaymentDialog from "./PaymentDialog";
import CopyLeadButton from "./CopyLeadButton";
import CheckTemplateButton from "./CheckTemplateButton";
import CompleteLeadCopyButton from "./CompleteLeadCopyButton";
import CxUpdateRequestButton from "./CxUpdateRequestButton";
import TechUpdateRequestButton from "./TechUpdateRequestButton";
import TechnicianDelayAlertButton from "./TechnicianDelayAlertButton";
import NoteThread from "./NoteThread";
import { CustomerMoodControl } from "./CustomerMoodControl";
import { ContactHistoryStrip, FirstContactControl } from "./FirstContactControl";
import { isLocationOnlyOperator } from "@/lib/operator-privacy";
import NearbyAreasList, { type NearbyAreasData } from "./NearbyAreasList";
import CancellationRequestSheet from "./CancellationRequestSheet";
import CancellationRequestPanel from "./CancellationRequestPanel";
import NumberNameCombobox from "./NumberNameCombobox";
import QuoPhoneTrigger from "./QuoPhoneTrigger";
import MultiDateTimePicker from "./MultiDateTimePicker";
import AssignLeadToOperatorDialog from "./AssignLeadToOperatorDialog";
import { LEAD_STATUS_CONFIG, type Lead, type LeadStatus, type LeadCancellationRequest, type AppRole } from "@/types";
import { toast } from "sonner";
import { useDuplicatePhoneCheck } from "@/hooks/useDuplicatePhoneCheck";
import { motion } from "framer-motion";
import { logActivity } from "@/lib/activity";
import { getChangeableStatuses, canChangeStatus, canSaveLeadStatus, viewOnlyStatus } from "@/lib/constants";
import QuoteApprovedButton from "./QuoteApprovedButton";
import { isOperatorRole } from "@/lib/access";
import { optimizeImageForUpload } from "@/lib/image-upload";
import {
  canCreateCancellationRequest,
  createCancellationRequest,
  fetchPendingCancellationRequest,
  reviewCancellationRequest,
} from "@/lib/cancellation-requests";
import { updateLeadById } from "@/lib/lead-updates";
import { requestQuoteApproval } from "@/lib/quote-approval-requests";
import QuoteBreakdownFields from "./QuoteBreakdownFields";
import { hasMaterialCharge, termsAllowMaterials, termsRecordAmount, validateDiagnosticFee, validateLaborPercent, validateQuoteBreakdown, type QuoteFormValue } from "@/lib/quote-breakdown";
import TechnicianShareFields from "./TechnicianShareFields";
import { operatorQuoteFormValue } from "@/lib/operator-quote";
import { createPaymentRequest, findPaymentRequestToApprove, recordDirectPayment, reviewPaymentRequest, PAYMENT_REQUEST_TYPE_LABELS, shouldOfferPaymentTypeChoice, type LeadPaymentRequest, type PaymentRequestType } from "@/lib/payment-requests";
import { DateInput } from "@/components/ui/date-input";
import { TimeInput } from "@/components/ui/time-input";

interface Props {
  leadId: string;
  onClose: () => void;
  onUpdate: () => void;
}

type LeadFormState = Partial<Lead> & { materials_included?: boolean };
type TrackedLeadField =
  | "customer_name"
  | "customer_email"
  | "customer_phone"
  | "service_type"
  | "address"
  | "half_address"
  | "city"
  | "state"
  | "zip_code"
  | "status"
  | "scheduled_date"
  | "scheduled_time_start"
  | "scheduled_time_end"
  | "expected_completion_date"
  | "number_name"
  | "quote"
  | "service_details"
  | "customer_schedule_requirements"
  | "reference_name"
  | "source_url"
  | "tech_name"
  | "tech_number"
  | "terms"
  | "labor_amount"
  | "material_amount"
  | "for_you_amount"
  | "for_us_amount"
  | "diagnostic_fee_amount"
  | "for_you_labor_percent"
  | "for_us_labor_percent"
  | "for_you_diagnostic_amount"
  | "for_us_diagnostic_amount"
  | "amount";

const SectionHeader = ({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: React.ElementType;
  title: string;
  subtitle?: string;
}) => (
  <div className="mb-5 flex items-start gap-3">
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border border-primary/10 bg-gradient-to-br from-primary/[0.10] to-primary/[0.04] shadow-inner">
      <Icon className="h-4 w-4 text-primary/80" />
    </div>
    <div className="min-w-0">
      <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">{title}</h3>
      {subtitle && <p className="mt-0.5 text-[12px] text-muted-foreground">{subtitle}</p>}
    </div>
  </div>
);

const StatusDropdownFiltered = ({
  value,
  onChange,
  role,
}: {
  value: string | undefined;
  onChange: (v: string) => void;
  role?: string | null;
}) => {
  const changeable = getChangeableStatuses(role);
  const viewOnly = viewOnlyStatus(role, value);
  const isOpr = isOperatorRole(role as AppRole | null | undefined);

  return (
    <Select value={value} onValueChange={onChange} disabled={isOpr}>
      <SelectTrigger className="h-11 rounded-xl border-border/60 bg-background text-foreground shadow-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {viewOnly && (
          <SelectItem value={viewOnly} disabled>
            {LEAD_STATUS_CONFIG[viewOnly].label} (view only)
          </SelectItem>
        )}
        {changeable.map((key) => {
          const cfg = LEAD_STATUS_CONFIG[key];
          return cfg ? (
            <SelectItem key={key} value={key}>
              {cfg.label}
            </SelectItem>
          ) : null;
        })}
      </SelectContent>
    </Select>
  );
};

/**
 * Read a money input. An empty field clears the value, and a literal 0 is kept:
 * `parseFloat(value) || null` turned 0 into null, so typing 0 silently blanked
 * the field instead of saving it.
 */
const parseAmountInput = (value: string): number | null => {
  if (value.trim() === "") return null;
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const LeadDetailPanel = ({ leadId, onClose, onUpdate }: Props) => {
  const { user, role, profile, canAccess } = useAuth();
  const queryClient = useQueryClient();

  const [saved, setSaved] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentRequestType, setPaymentRequestType] = useState<PaymentRequestType>("paid");
  const [paymentTypeChoice, setPaymentTypeChoice] = useState(false);
  // Admin on a lead awaiting payment approval: the pending request the dialog approves.
  const [approvalRequest, setApprovalRequest] = useState<LeadPaymentRequest | null>(null);
  const [cancelRequestOpen, setCancelRequestOpen] = useState(false);
  const [cancelRequestLoading, setCancelRequestLoading] = useState(false);
  const [adminCancelOpen, setAdminCancelOpen] = useState(false);
  const [statusHistoryOpen, setStatusHistoryOpen] = useState(false);
  const [urgentCheckOpen, setUrgentCheckOpen] = useState(false);
  const [adminCancelLoading, setAdminCancelLoading] = useState(false);
  const [cancelReviewLoading, setCancelReviewLoading] = useState(false);

  const { data: lead, isLoading } = useQuery({
    queryKey: ["lead", leadId, role, user?.id],
    enabled: !!user,
    queryFn: async () => {
      if (!user) throw new Error("User not found");

      let query = supabase.from("leads").select("*").eq("id", leadId);

      if (role === "customer_service") {
        query = query.eq("created_by", user.id);
      }

      const { data, error } = await query.single();
      if (error) throw error;
      return data as Lead;
    },
  });

  const { data: lastEditorName } = useQuery({
    queryKey: ["lead-last-editor", lead?.last_edited_by],
    enabled: !!lead?.last_edited_by || !!lead?.last_edited_by_name,
    queryFn: async () => {
      if (!lead?.last_edited_by) return lead?.last_edited_by_name || null;

      const { data, error } = await supabase
        .from("profiles_public" as never)
        .select("full_name")
        .eq("id", lead.last_edited_by)
        .maybeSingle();

      if (error) return lead.last_edited_by_name || null;
      return (data as { full_name?: string } | null)?.full_name || lead.last_edited_by_name || null;
    },
  });

  const { data: pendingCancellationRequest = null, refetch: refetchPendingCancellationRequest } = useQuery({
    queryKey: ["lead-cancellation-request", leadId],
    enabled: !!leadId,
    queryFn: () => fetchPendingCancellationRequest(leadId),
  });

  const [form, setForm] = useState<LeadFormState>({});

  useEffect(() => {
    if (lead) {
      setForm({ ...lead, materials_included: hasMaterialCharge(lead.material_amount) });
    }
  }, [lead]);

  // The copy buttons follow the terms and amounts currently selected in the form
  // (as on the lead page), so switching Quote Terms switches the Copy Technician
  // Message before saving. Amounts are trimmed the same way the save does.
  const copyLead = useMemo(() => {
    if (!lead || form.id !== lead.id) return lead;
    const terms = (form.terms ?? null) as Lead["terms"];
    return {
      ...lead,
      terms,
      labor_amount: termsRecordAmount(terms) ? (form.labor_amount ?? null) : null,
      material_amount: termsAllowMaterials(terms) && form.materials_included ? (form.material_amount ?? null) : null,
      for_you_amount: form.for_you_amount ?? null,
      for_us_amount: form.for_us_amount ?? null,
      diagnostic_fee_amount: form.diagnostic_fee_amount ?? null,
      for_you_labor_percent: form.for_you_labor_percent ?? null,
      for_us_labor_percent: form.for_us_labor_percent ?? null,
      for_you_diagnostic_amount: form.for_you_diagnostic_amount ?? null,
      for_us_diagnostic_amount: form.for_us_diagnostic_amount ?? null,
    } as Lead;
  }, [lead, form.id, form.terms, form.labor_amount, form.material_amount, form.materials_included, form.for_you_amount, form.for_us_amount, form.diagnostic_fee_amount, form.for_you_labor_percent, form.for_us_labor_percent, form.for_you_diagnostic_amount, form.for_us_diagnostic_amount]);

  const { isDuplicate, duplicateLeadName } = useDuplicatePhoneCheck(form.customer_phone || "", leadId);

  const formattedEditedAt = useMemo(() => {
    if (!lead?.last_edited_at) return null;
    try {
      return format(new Date(lead.last_edited_at), "MMM d, yyyy • h:mm a");
    } catch {
      return lead.last_edited_at;
    }
  }, [lead?.last_edited_at]);

  const buildLeadChanges = () => {
    if (!lead) return {};

    const changes: Record<string, { before: unknown; after: unknown }> = {};

    const fieldsToTrack: TrackedLeadField[] = [
      "customer_name",
      "customer_email",
      "customer_phone",
      "service_type",
      "address",
      "half_address",
      "city",
      "state",
      "zip_code",
      "status",
      "scheduled_date",
      "scheduled_time_start",
      "scheduled_time_end",
      "expected_completion_date",
      "number_name",
      "quote",
      "service_details",
      "customer_schedule_requirements",
      "reference_name",
      "source_url",
      "tech_name",
      "tech_number",
      "terms",
      "labor_amount",
      "material_amount",
      "for_you_amount",
      "for_us_amount",
      "diagnostic_fee_amount",
      "for_you_labor_percent",
      "for_us_labor_percent",
      "for_you_diagnostic_amount",
      "for_us_diagnostic_amount",
      "amount",
    ];

    for (const field of fieldsToTrack) {
      const before = lead[field];
      const after = form[field];

      if ((before ?? null) !== (after ?? null)) {
        changes[field] = {
          before: before ?? null,
          after: after ?? null,
        };
      }
    }

    return changes;
  };

  const update = <K extends keyof Lead>(key: K, value: Lead[K]) => {
    if (key === "status" && !canChangeStatus(role, value as LeadStatus)) {
      toast.error("You do not have permission to set that status");
      return;
    }
    if (key === "status" && (value === "paid" || value === "partial_paid")) {
      setPaymentRequestType(value);
      setPaymentTypeChoice(shouldOfferPaymentTypeChoice(role, value, lead?.status));
      void findPaymentRequestToApprove(role, lead).then((request) => {
        setApprovalRequest(request);
        setPaymentOpen(true);
      });
      return;
    }
    if (key === "status" && value === "cancelled") {
      if (role === "admin") {
        setAdminCancelOpen(true);
      } else if (canCreateCancellationRequest(role)) {
        setCancelRequestOpen(true);
      } else {
        toast.error("You do not have permission to request cancellation");
      }
      return;
    }
    // CS, CS Admin, and Admin all review the conversation before Urgent. The
    // database gate also blocks direct status writes for these roles; Processor
    // remains exempt for dispatch operations.
    if (key === "status" && value === "urgent_job" && showsUrgentCheck(role)) {
      setUrgentCheckOpen(true);
      return;
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  // The database has already moved the lead to urgent by the time this runs.
  // Form state is synced here so the next save does not write the old status and
  // quietly take the lead back out of urgent.
  const handleUrgentProceed = () => {
    setForm((prev) => ({ ...prev, status: "urgent_job" as LeadStatus }));
    queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
    queryClient.invalidateQueries({ queryKey: ["leads"] });
    onUpdate();
  };

  const jobCompletionState = useMemo(() => {
    if (form.status !== "job_in_progress" || !form.expected_completion_date) return null;
    const today = new Date().toISOString().slice(0, 10);
    if (form.expected_completion_date < today) return "overdue";
    if (form.expected_completion_date === today) return "due_today";
    return "on_track";
  }, [form.status, form.expected_completion_date]);

  const handleCancellationRequestSubmit = async (comment: string, proof: string, proofImage: File | null, aiReasonCode?: string, aiReasonApplied?: boolean, aiSuggestedReason?: string) => {
    if (!user || !lead) return;

    setCancelRequestLoading(true);
    try {
      await createCancellationRequest({
        lead,
        userId: user.id,
        userName: profile?.full_name || user.email || "Unknown user",
        requesterRole: role,
        comment,
        proof,
        proofImage,
        aiReasonCode,
        aiReasonApplied,
        aiSuggestedReason,
      });
      toast.success("Cancellation request sent for approval");
      setCancelRequestOpen(false);
      setForm((prev) => ({ ...prev, status: "cancellation_requested" as LeadStatus }));
      await refetchPendingCancellationRequest();
      queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
      onUpdate();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to request cancellation");
    } finally {
      setCancelRequestLoading(false);
    }
  };

  const handleAdminCancelSubmit = async (comment: string, proof: string, proofImage: File | null, aiReasonCode?: string, aiReasonApplied?: boolean) => {
    if (!user || !lead) return;

    setAdminCancelLoading(true);
    try {
      let proofImagePath: string | null = null;
      if (proofImage) {
        const optimized = await optimizeImageForUpload(proofImage);
        const ext = optimized.name.split(".").pop() || "jpg";
        proofImagePath = `cancellation-requests/${leadId}_${Date.now()}.${ext}`;
        const { error: uploadError } = await supabase.storage.from("lead-photos").upload(proofImagePath, optimized);
        if (uploadError) throw uploadError;
      }

      const reason = [
        comment.trim() ? `Comment: ${comment.trim()}` : "",
        proof.trim() ? `Proof: ${proof.trim()}` : "",
        proofImagePath ? `Proof image: ${proofImagePath}` : "",
        aiReasonApplied ? `(AI Reason: ${aiReasonCode})` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const { error } = await supabase
        .from("leads")
        .update({
          status: "cancelled",
          cancellation_reason: reason,
          cs_tag: null,
          last_edited_by: user.id,
          last_edited_by_name: profile?.full_name || user.email || "Unknown user",
          updated_at: new Date().toISOString(),
          last_edited_at: new Date().toISOString(),
        } as never)
        .eq("id", leadId);

      if (error) throw error;

      await logActivity(user.id, "status_changed", "lead", leadId, {
        target_name: lead.job_id,
        customer_name: lead.customer_name,
        job_id: lead.job_id,
        status_from: lead.status,
        status_to: "cancelled",
        cancellation_reason: reason,
      });

      toast.success("Lead cancelled");
      setAdminCancelOpen(false);
      queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
      onUpdate();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel lead");
    } finally {
      setAdminCancelLoading(false);
    }
  };

  const handleCancellationReview = async (action: "approved" | "rejected") => {
    if (!user || !lead || !pendingCancellationRequest) return;

    setCancelReviewLoading(true);
    try {
      await reviewCancellationRequest({
        request: pendingCancellationRequest as LeadCancellationRequest,
        lead,
        reviewerRole: role,
        action,
      });
      toast.success(action === "approved" ? "Lead cancelled" : "Cancellation request rejected");
      await refetchPendingCancellationRequest();
      queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
      onUpdate();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to review cancellation request");
    } finally {
      setCancelReviewLoading(false);
    }
  };

  const payment = isOperatorRole(role) ? null : recordedPayment(lead);
  const handlePaymentConfirm = async (amount: number, screenshotFile: File | null, comment: string | undefined, operationId: string, paymentMethod: PaymentMethod) => {
    if (!user || !lead || paymentLoading) return;
    setPaymentLoading(true);
    try {
      if (approvalRequest) {
        // Approve the Processor's pending request, so the lead keeps its requested amount.
        await reviewPaymentRequest({
          request: approvalRequest, lead: lead, reviewerId: user.id,
          reviewerName: profile?.full_name || user.email || "Unknown user", reviewerRole: role,
          action: "approved", operationId, paymentMethod,
        });
        toast.success(`Request approved: lead marked ${PAYMENT_REQUEST_TYPE_LABELS[approvalRequest.request_type]} ($${Number(approvalRequest.amount).toFixed(2)})`);
        setApprovalRequest(null);
        setPaymentOpen(false);
        queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
        queryClient.invalidateQueries({ queryKey: ["leads"] });
        queryClient.invalidateQueries({ queryKey: ["pending-payment-requests-count"] });
        onUpdate();
        return;
      }
      if (role === "processor") {
        await createPaymentRequest({
          lead,
          userId: user.id,
          userName: profile?.full_name || user.email || "Unknown user",
          requesterRole: role,
          requestType: paymentRequestType,
          amount,
          paymentMethod,
          comment,
          screenshotFile,
          operationId,
        });
        setForm((prev) => ({ ...prev, status: "payment_requested" }));
        setPaymentOpen(false);
        queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
        queryClient.invalidateQueries({ queryKey: ["leads"] });
        onUpdate();
        toast.success(`${PAYMENT_REQUEST_TYPE_LABELS[paymentRequestType]} request sent for Admin approval`);
        return;
      }
      await recordDirectPayment({
        lead, userId: user.id, requesterRole: role, requestType: paymentRequestType,
        amount, paymentMethod, screenshotFile, operationId,
      });
      setPaymentOpen(false);

      toast.success(`Payment recorded & status updated to ${PAYMENT_REQUEST_TYPE_LABELS[paymentRequestType]}`);
      queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      onUpdate();
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Failed to record payment");
    } finally {
      setPaymentLoading(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!user) return;
      const quoteError = validateQuoteBreakdown({ terms: form.terms || "", laborAmount: String(form.labor_amount ?? ""), materialAmount: String(form.material_amount ?? ""), includesMaterials: Boolean(form.materials_included) });
      if (quoteError) throw new Error(quoteError);
      const asText = (value: number | null | undefined) => (value == null ? "" : String(value));
      const feeError = validateDiagnosticFee(asText(form.diagnostic_fee_amount))
        || validateLaborPercent(asText(form.for_you_labor_percent)) || validateLaborPercent(asText(form.for_us_labor_percent))
        || validateDiagnosticFee(asText(form.for_you_diagnostic_amount)) || validateDiagnosticFee(asText(form.for_us_diagnostic_amount));
      if (feeError) throw new Error(feeError);
      if (isDuplicate) throw new Error(`Duplicate phone: ${duplicateLeadName}`);
      if (!form.status || !canSaveLeadStatus(role, form.status as LeadStatus, lead?.status)) {
        throw new Error("You do not have permission to set that status");
      }
      if (form.status === "cancelled" && role !== "admin") {
        throw new Error("Please send a cancellation request instead of cancelling directly");
      }

      const previousStatus = lead?.status;
      const newStatus = form.status;
      const changes = buildLeadChanges();
      const quoteApprovalRequested =
        role === "customer_service" &&
        newStatus === "pending_to_send" &&
        previousStatus !== "pending_to_send";
      const savedStatus = quoteApprovalRequested ? previousStatus : newStatus;
      if (!savedStatus) throw new Error("Current lead status is unavailable");
      if (quoteApprovalRequested) delete changes.status;

      let addressLatitude = lead?.latitude ?? null;
      let addressLongitude = lead?.longitude ?? null;
      let addressCity = form.city || null;
      let addressState = form.state || null;
      let addressZip = form.zip_code || null;
      const addressChanged = form.address.trim() !== (lead?.address ?? "").trim()
        || lead?.latitude == null
        || lead?.longitude == null;
      if (addressChanged) {
        addressLatitude = null;
        addressLongitude = null;
        addressCity = null;
        addressState = null;
        addressZip = null;
      }

      const updateData: Record<string, unknown> = {
        customer_name: form.customer_name,
        customer_email: form.customer_email,
        customer_phone: form.customer_phone,
        service_type: form.service_type,
        address: form.address,
        latitude: addressLatitude,
        longitude: addressLongitude,
        half_address: form.half_address,
        city: addressCity,
        state: addressState,
        zip_code: addressZip,
        status: savedStatus,
        scheduled_date: form.scheduled_date,
        scheduled_time_start: form.scheduled_time_start,
        scheduled_time_end: form.scheduled_time_end,
        expected_completion_date: form.expected_completion_date || null,
        last_edited_by: user.id,
        last_edited_by_name: profile?.full_name || user.email || "Unknown user",
        last_edited_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        number_name: form.number_name,
        quote: form.quote,
        service_details: form.service_details,
        customer_schedule_requirements: form.customer_schedule_requirements,
        reference_name: form.reference_name,
        tech_name: role !== "customer_service" && role !== "cs_admin" ? form.tech_name : lead?.tech_name,
        tech_number: role !== "customer_service" && role !== "cs_admin" ? form.tech_number : lead?.tech_number,
        terms: form.terms,
        labor_amount: termsRecordAmount(form.terms) ? form.labor_amount : null,
        material_amount: termsAllowMaterials(form.terms) && form.materials_included ? form.material_amount : null,
        for_you_amount: role !== "customer_service" && role !== "cs_admin" ? form.for_you_amount : lead?.for_you_amount,
        for_us_amount: role !== "customer_service" && role !== "cs_admin" ? form.for_us_amount : lead?.for_us_amount,
        // Beside For You / For Us, with the same role gate (2026-11-16).
        diagnostic_fee_amount: role !== "customer_service" && role !== "cs_admin" ? (form.diagnostic_fee_amount ?? null) : (lead?.diagnostic_fee_amount ?? null),
        for_you_labor_percent: role !== "customer_service" && role !== "cs_admin" ? (form.for_you_labor_percent ?? null) : (lead?.for_you_labor_percent ?? null),
        for_us_labor_percent: role !== "customer_service" && role !== "cs_admin" ? (form.for_us_labor_percent ?? null) : (lead?.for_us_labor_percent ?? null),
        for_you_diagnostic_amount: role !== "customer_service" && role !== "cs_admin" ? (form.for_you_diagnostic_amount ?? null) : (lead?.for_you_diagnostic_amount ?? null),
        for_us_diagnostic_amount: role !== "customer_service" && role !== "cs_admin" ? (form.for_us_diagnostic_amount ?? null) : (lead?.for_us_diagnostic_amount ?? null),
      };

      if (form.status === "cancelled") {
        updateData.cancellation_reason = null;
      }

      if (!quoteApprovalRequested && form.status !== lead?.status) {
        (updateData as Record<string, unknown>).cs_tag = null;
      }

      try {
        await updateLeadById(leadId, updateData as Record<string, unknown>);
      } catch (saveErr: unknown) {
        const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        if (msg.includes("expected_completion_date")) {
          const { expected_completion_date: _, ...fallbackData } = updateData as Record<string, unknown>;
          await updateLeadById(leadId, fallbackData);
        } else {
          throw saveErr;
        }
      }

      if (addressChanged && form.address.trim()) {
        void geocodeAndPersistLeadAddress(leadId, form.address).then((updated) => {
          if (updated) {
            queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
            onUpdate();
          }
        });
      }

      if (quoteApprovalRequested && lead) {
        await requestQuoteApproval({ lead, requesterId: user.id });
      }

      // Status alerts (Urgent Job, Need Tech, Job in Progress, Quote Updated) are
      // sent by the database when the lead is saved (leads_notify_change).

      if (Object.keys(changes).length > 0) {
        await logActivity(user.id, "updated", "lead", leadId, {
          target_name: lead?.job_id || leadId,
          customer_name: form.customer_name,
          job_id: lead?.job_id || null,
          changes,
        });
      }

      if (previousStatus !== savedStatus) {
        await logActivity(user.id, "status_changed", "lead", leadId, {
          target_name: lead?.job_id || leadId,
          customer_name: form.customer_name,
          job_id: lead?.job_id || null,
          status_from: previousStatus,
          status_to: savedStatus,
          changes: {
            status: {
              before: previousStatus ?? null,
              after: savedStatus ?? null,
            },
          },
        });
      }

      return { quoteApprovalRequested };
    },
    onSuccess: (result) => {
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
      toast.success(result?.quoteApprovalRequested ? "Lead saved and quote sent for approval" : "Lead saved");
      queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
      onUpdate();
    },
    onError: (err: unknown) => toast.error("Save failed: " + (err instanceof Error ? err.message : "Unknown error")),
  });

  const isCS = role === "customer_service";
  const isProcessor = role === "processor";
  const isOpr = isOperatorRole(role);
  const isAdmin = role === "admin";
  // A plain Operator sees half the labor and parts/materials only (operator-quote.ts).
  const formQuote: QuoteFormValue = { terms: form.terms || "", laborAmount: String(form.labor_amount ?? ""), materialAmount: String(form.material_amount ?? ""), includesMaterials: Boolean(form.materials_included) };
  const quoteSection = role === "opr" ? operatorQuoteFormValue(formQuote, lead?.show_quote_to_opr) : formQuote;
  const isCsAdmin = role === "cs_admin";
  const hasQuickChatAccess = canAccess("quick_chat");
  const hasTechQuickChatAccess = canAccess("tech_quick_chat");
  // CS Admin has the same limited view of processor internals as CS users.
  const hideProcessorDetails = isCS || isCsAdmin;

  const labelClass = "text-[12px] font-semibold tracking-[-0.01em] text-foreground/82";
  const fieldClass =
    "crm-lead-card-inner h-11 rounded-xl border-border/60 bg-transparent text-foreground shadow-[0_16px_24px_-22px_rgba(59,130,246,0.12)] placeholder:text-muted-foreground/55 dark:shadow-none";
  const areaClass =
    "crm-lead-card-inner rounded-xl border-border/60 bg-transparent text-foreground shadow-[0_16px_24px_-22px_rgba(59,130,246,0.12)] placeholder:text-muted-foreground/55 resize-none dark:shadow-none";
  const sectionClass = "glass-panel rounded-[26px] border border-border/65 p-5 shadow-[0_24px_46px_-32px_rgba(59,130,246,0.16)] dark:shadow-none";

  if (isLoading || !lead) {
    return (
      <div className="fixed inset-0 z-40 flex">
        <div className="flex-1 bg-foreground/15" onClick={onClose} />
        <div className="w-[58%] max-w-4xl border-l border-border bg-card p-6 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="h-8 w-8 rounded-full border-2 border-muted-foreground/20 border-t-primary animate-spin" />
            <p className="text-sm text-muted-foreground">Loading lead...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="flex-1 bg-foreground/20"
        onClick={onClose}
      />

      <motion.div
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", stiffness: 280, damping: 30 }}
        className="w-[58%] max-w-4xl overflow-y-auto border-l border-border bg-[linear-gradient(to_bottom,rgba(255,255,255,0.02),transparent)] bg-card"
      >
        <div className="glass-panel-strong sticky top-0 z-20 border-b border-border/60">
          <div className="px-6 pt-5 pb-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="mb-3 flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 rounded-full border border-primary/10 bg-primary/[0.06] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
                    <Sparkles className="h-2.5 w-2.5" />
                    Lead Detail
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground/65">{lead.job_id}</span>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <h2 className="max-w-[360px] truncate text-[20px] font-semibold tracking-[-0.025em] text-foreground">
                    {lead.customer_name}
                  </h2>
                  <StatusBadge status={lead.status as LeadStatus} />
                  <LeadCoverageBadge
                    level={lead.coverage_level}
                    count={lead.coverage_tech_count}
                    areaLabel={lead.coverage_area_label}
                  />
                  {lead.source_url && (
                    <QuoTag href={lead.source_url} size="md" />
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-3 text-[12px] text-muted-foreground">
                  {lead.created_at && (
                    <span className="inline-flex items-center gap-1.5">
                      <CalendarDays className="h-3.5 w-3.5" />
                      Created {format(new Date(lead.created_at), "MMM d, yyyy")}
                    </span>
                  )}

                  {/* Call / text history (Operators cannot read leads directly, so they have none). */}
                  {!isLocationOnlyOperator(role) && (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <FirstContactControl leadId={lead.id} />
                      <ContactHistoryStrip leadId={lead.id} />
                    </span>
                  )}
                  <CustomerMoodControl leadId={lead.id} offerWhenEmpty />

                  {(formattedEditedAt || lastEditorName) && (
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {lastEditorName ? `Edited by ${lastEditorName}` : "Edited"}
                      {formattedEditedAt ? ` • ${formattedEditedAt}` : ""}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {hasQuickChatAccess && lead.customer_phone && (
                  <QuoPhoneTrigger
                    contactName={lead.customer_name}
                    phone={lead.customer_phone}
                    showLastMessageTime
                    chatType="customer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20 transition-all no-underline shadow-sm"
                  >
                    <MessageSquare className="h-4 w-4" />
                    <span>CX Quick Chat</span>
                  </QuoPhoneTrigger>
                )}
                {hasTechQuickChatAccess && lead.tech_number && (
                  <QuoPhoneTrigger
                    contactName={lead.tech_name || "Technician"}
                    phone={lead.tech_number}
                    showLastMessageTime
                    chatType="tech"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-all no-underline shadow-sm"
                  >
                    <Wrench className="h-4 w-4" />
                    <span>Tech Quick Chat</span>
                  </QuoPhoneTrigger>
                )}
                <CopyLeadButton lead={copyLead ?? lead} />
                <CheckTemplateButton lead={lead} />
                <CompleteLeadCopyButton lead={copyLead ?? lead} />
                <CxUpdateRequestButton leadId={lead.id} customerName={lead.customer_name} />
                <TechUpdateRequestButton leadId={lead.id} customerName={lead.customer_name} />
                <TechnicianDelayAlertButton leadId={lead.id} status={lead.status} techName={lead.tech_name} techNumber={lead.tech_number} />

                {!isOpr && (
                  <Button
                    onClick={() => saveMutation.mutate()}
                    disabled={saveMutation.isPending || isDuplicate}
                    size="sm"
                    className="min-w-[92px] gap-1.5 rounded-xl shadow-sm"
                  >
                    {saved ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Saved
                      </>
                    ) : saveMutation.isPending ? (
                      "Saving..."
                    ) : (
                      <>
                        <Save className="h-3.5 w-3.5" />
                        Save
                      </>
                    )}
                  </Button>
                )}

                <button
                  onClick={onClose}
                  className="rounded-xl border border-border/60 bg-background p-2 text-muted-foreground transition-all duration-200 hover:bg-accent hover:text-foreground"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </div>
            </div>

            <div className="crm-lead-card-footer mt-4 rounded-2xl p-4">
              <div className="mb-2 flex items-center justify-between">
                <Label className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground/70">
                  Current Status
                </Label>
                {isDuplicate && (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-destructive/15 bg-destructive/[0.07] px-2.5 py-1 text-[10px] font-medium text-destructive">
                    <AlertCircle className="h-3 w-3" />
                    Duplicate phone: {duplicateLeadName}
                  </div>
                )}
              </div>
              {lead && (
                <QuoteApprovedButton
                  lead={lead}
                  className="mb-2"
                  onApproved={(status) => {
                    setForm((previous) => ({ ...previous, status }));
                    queryClient.invalidateQueries({ queryKey: ["lead", leadId] });
                    onUpdate();
                  }}
                />
              )}
              <div className="flex gap-2">
                <div className="flex-1 min-w-0">
                  <StatusDropdownFiltered value={form.status} onChange={(v) => update("status", v as LeadStatus)} role={role} />
                </div>
                <Button variant="outline" className="h-11 shrink-0 gap-1.5 px-3 rounded-xl border-border/60" onClick={() => setStatusHistoryOpen(true)}>
                  <History className="h-4 w-4 text-muted-foreground" />
                  <span className="text-xs font-medium text-muted-foreground">History</span>
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 pt-5">
          <CancellationRequestPanel
            request={pendingCancellationRequest as LeadCancellationRequest | null}
            role={role}
            loading={cancelReviewLoading}
            onApprove={() => handleCancellationReview("approved")}
            onReject={() => handleCancellationReview("rejected")}
          />
        </div>

        <div className="space-y-6 p-6">
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={User}
              title="Customer Information"
              subtitle="Primary contact details, service request, and intake information."
            />

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className={labelClass}>Name</Label>
                <Input
                  value={form.customer_name ?? ""}
                  onChange={(e) => update("customer_name", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Number Name</Label>
                <NumberNameCombobox
                  value={form.number_name}
                  onChange={(value) => update("number_name", value)}
                  disabled={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Phone</Label>
                <Input
                  value={form.customer_phone ?? ""}
                  onChange={(e) => update("customer_phone", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  className={`${fieldClass} ${isDuplicate ? "border-destructive ring-1 ring-destructive/40" : ""}`}
                />
                {form.customer_phone && (
                  <QuoPhoneTrigger
                    contactName={form.customer_name ?? "Lead"}
                    phone={String(form.customer_phone)}
                    chatType="customer"
                    className="text-xs font-medium"
                  >
                    {String(form.customer_phone)}
                  </QuoPhoneTrigger>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Email</Label>
                <Input
                  value={form.customer_email ?? ""}
                  onChange={(e) => update("customer_email", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Service Type</Label>
                <ServiceCombobox
                  value={form.service_type ?? ""}
                  onChange={(val) => update("service_type", val)}
                  disabled={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Quote</Label>
                <Input
                  value={form.quote ?? ""}
                  onChange={(e) => update("quote", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              <div className="col-span-2 space-y-1.5">
                <Label className={labelClass}>Service Details</Label>
                <Textarea
                  value={form.service_details ?? ""}
                  onChange={(e) => update("service_details", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  rows={4}
                  className={`${areaClass} min-h-[108px]`}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Schedule Requirements</Label>
                <MultiDateTimePicker
                  value={form.customer_schedule_requirements ?? ""}
                  onChange={(val) => update("customer_schedule_requirements", val)}
                  readOnly={isProcessor || isOpr}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Reference</Label>
                <Input
                  value={form.reference_name ?? ""}
                  onChange={(e) => update("reference_name", e.target.value)}
                  readOnly={isProcessor || isOpr}
                  className={fieldClass}
                />
              </div>

              {form.source_url && (
                <div className="col-span-2 space-y-1.5">
                  <Label className={labelClass}>Source URL (Intake Chat Link)</Label>
                  <div className="flex gap-2">
                    <Input
                      value={form.source_url ?? ""}
                      readOnly
                      className={`${fieldClass} flex-1`}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => window.open(form.source_url!, "_blank")}
                      className="shrink-0 flex items-center gap-1.5 h-10 px-4 rounded-[14px]"
                    >
                      <ExternalLink className="h-4 w-4" />
                      <span>Quo Chat Thread</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.03 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={MapPin}
              title="Address"
              subtitle="Customer location details used for routing and scheduling."
            />

            <div className="space-y-1.5">
              <Label className={labelClass}>Address</Label>
              <Input
                value={form.address ?? ""}
                onChange={(e) => update("address", e.target.value)}
                readOnly={isProcessor || isOpr}
                placeholder="Full address"
                className={fieldClass}
              />
            </div>

            <div className="mt-4 space-y-1.5">
              <Label className={labelClass}>Half Address</Label>
              <Input
                value={form.half_address ?? ""}
                onChange={(e) => update("half_address", e.target.value)}
                readOnly={isProcessor || isOpr}
                placeholder="Shortened address shown to operators"
                className={fieldClass}
              />
            </div>
          </motion.div>

          {quoteSection && <QuoteBreakdownFields readOnly={isOpr} value={quoteSection} onChange={(value) => setForm((previous) => ({ ...previous, terms: value.terms || null, labor_amount: parseAmountInput(value.laborAmount), material_amount: parseAmountInput(value.materialAmount), materials_included: value.includesMaterials }))} />}

          {!hideProcessorDetails && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: 0.06 }}
              className={sectionClass}
            >
              <SectionHeader
                icon={Wrench}
                title="Processor Details"
                subtitle="Assigned technician, quote mode, and internal cost breakdown."
              />

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className={labelClass}>Tech Name</Label>
                  <Input
                    value={form.tech_name ?? ""}
                    onChange={(e) => update("tech_name", e.target.value)}
                    className={fieldClass}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className={labelClass}>Tech Number</Label>
                  <Input
                    value={form.tech_number ?? ""}
                    onChange={(e) => update("tech_number", e.target.value)}
                    className={fieldClass}
                  />
                  {form.tech_number && (
                    <QuoPhoneTrigger
                      contactName={form.tech_name ?? "Technician"}
                      phone={String(form.tech_number)}
                      chatType="tech"
                      className="text-xs font-medium"
                    >
                      {String(form.tech_number)}
                    </QuoPhoneTrigger>
                  )}
                </div>


                {/* Internal Technician Share by terms (owner formats 2026-11-16). */}
                <TechnicianShareFields
                  idPrefix="panel"
                  terms={form.terms}
                  materialsIncluded={Boolean(form.materials_included)}
                  values={{
                    for_you_amount: form.for_you_amount == null ? "" : String(form.for_you_amount),
                    for_us_amount: form.for_us_amount == null ? "" : String(form.for_us_amount),
                    for_you_labor_percent: form.for_you_labor_percent == null ? "" : String(form.for_you_labor_percent),
                    for_us_labor_percent: form.for_us_labor_percent == null ? "" : String(form.for_us_labor_percent),
                    diagnostic_fee_amount: form.diagnostic_fee_amount == null ? "" : String(form.diagnostic_fee_amount),
                    for_you_diagnostic_amount: form.for_you_diagnostic_amount == null ? "" : String(form.for_you_diagnostic_amount),
                    for_us_diagnostic_amount: form.for_us_diagnostic_amount == null ? "" : String(form.for_us_diagnostic_amount),
                  }}
                  onChange={(field, value) => update(field, parseAmountInput(value))}
                  labelClassName={labelClass}
                  inputClassName={fieldClass}
                />
              </div>
            </motion.div>
          )}

          {!hideProcessorDetails && (
            <NearbyAreasList
              leadId={leadId}
              customerAddress={form.address ?? lead.address ?? null}
              customerCity={form.city ?? lead.city ?? null}
              customerState={form.state ?? lead.state ?? null}
              customerZip={form.zip_code ?? lead.zip_code ?? null}
              latitude={(lead as unknown as { latitude?: number | null }).latitude ?? null}
              longitude={(lead as unknown as { longitude?: number | null }).longitude ?? null}
              savedNearbyAreas={
                ((lead as unknown as { nearby_areas?: unknown }).nearby_areas as NearbyAreasData | null) ?? null
              }
              canManage={isAdmin || isProcessor}
            />
          )}

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.09 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={Clock}
              title="Schedule"
              subtitle="Date, time window, and payment amount when applicable."
            />

            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label className={labelClass}>Date</Label>
                <DateInput
                  aria-label="Date"
                  value={form.scheduled_date ?? ""}
                  onChange={(value) => update("scheduled_date", value)}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>Start Time</Label>
                <TimeInput
                  aria-label="Start Time"
                  value={form.scheduled_time_start ?? ""}
                  onChange={(value) => update("scheduled_time_start", value)}
                  className={fieldClass}
                />
              </div>

              <div className="space-y-1.5">
                <Label className={labelClass}>End Time</Label>
                <TimeInput
                  aria-label="End Time"
                  value={form.scheduled_time_end ?? ""}
                  onChange={(value) => update("scheduled_time_end", value)}
                  className={fieldClass}
                />
              </div>
            </div>

            {(role === "admin" || role === "processor") && (form.status === "job_in_progress" || form.expected_completion_date) && (
              <div className="mt-4 space-y-2.5 rounded-2xl border border-sky-200/80 bg-sky-50/60 p-3.5 dark:border-sky-800/40 dark:bg-sky-950/20">
                <div className="flex items-center justify-between">
                  <Label className="text-[12px] font-semibold text-sky-950 dark:text-sky-200 flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    Expected Job Completion Date
                  </Label>
                  {jobCompletionState === "overdue" && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                      <AlertCircle className="h-3 w-3" />
                      Completion Overdue
                    </span>
                  )}
                  {jobCompletionState === "due_today" && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      <Clock className="h-3 w-3" />
                      Due Today
                    </span>
                  )}
                </div>
                <DateInput
                  aria-label="Expected Job Completion Date"
                  value={form.expected_completion_date ?? ""}
                  onChange={(value) => update("expected_completion_date", value)}
                  className={fieldClass}
                />
                {(role === "admin" || role === "processor") && (jobCompletionState === "overdue" || jobCompletionState === "due_today") && (
                  <div className="flex items-start gap-2 rounded-xl bg-rose-50/90 p-2.5 text-[11px] text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                    <span>
                      <strong>Reminder for Processor & Admin:</strong> This job {jobCompletionState === "overdue" ? "has exceeded" : "is expected to finish today on"} its target completion date ({form.expected_completion_date}). Please follow up with technician ({form.tech_name || "Unassigned"}).
                    </span>
                  </div>
                )}
                {form.expected_completion_date && jobCompletionState === "on_track" && (
                  <p className="text-[11px] text-sky-700 dark:text-sky-300">
                    🔔 Processors and Admins will be notified when this job reaches its completion date.
                  </p>
                )}
              </div>
            )}

            {payment && <RecordedPaymentBox payment={payment} className="mt-4" />}
            {canSeeTechSeries(role) && <TechMessageSummary lead={lead} className="mt-4" />}
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.12 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={MessageSquare}
              title="General Notes"
              subtitle="Shared notes and customer-related context."
            />
            <NoteThread leadId={leadId} noteType="general" label="General Notes" />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.15 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={MessageSquare}
              title="CS Notes"
              subtitle="Customer service notes and follow-up context."
            />
            <NoteThread leadId={leadId} noteType="cs" label="CS Notes" />
          </motion.div>

          {!hideProcessorDetails && !isOpr && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: 0.18 }}
              className={sectionClass}
            >
              <SectionHeader
                icon={FileText}
                title="Processor Notes"
                subtitle="Technician and processing-side internal notes."
              />
              <NoteThread leadId={leadId} noteType="processor" label="Processor Notes" />
            </motion.div>
          )}

          {(isAdmin || isProcessor || isOpr) && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: 0.19 }}
              className={sectionClass}
            >
              <SectionHeader
                icon={UserPlus}
                title="OPR Notes"
                subtitle="Notes shared with assigned operators."
              />
              <NoteThread leadId={leadId} noteType="opr" label="OPR Notes" />
            </motion.div>
          )}

          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.21 }}
            className={sectionClass}
          >
            <SectionHeader
              icon={FileText}
              title="Activity & Updates"
              subtitle="Recent changes, timeline activity, and lead history."
            />
            <LeadUpdatesSection leadId={leadId} />
          </motion.div>
        </div>

        <PaymentDialog
          open={paymentOpen}
          onOpenChange={setPaymentOpen}
          onConfirm={handlePaymentConfirm}
          loading={paymentLoading}
          mode={isProcessor ? "request" : "direct"}
          requestType={paymentRequestType}
          allowTypeChoice={paymentTypeChoice}
          onRequestTypeChange={setPaymentRequestType}
          approvalRequest={approvalRequest ? { amount: Number(approvalRequest.amount), paymentMethod: approvalRequest.payment_method, requestType: approvalRequest.request_type, requesterName: approvalRequest.requester_name } : null}
        />

        <CancellationRequestSheet
          open={cancelRequestOpen}
          onOpenChange={setCancelRequestOpen}
          onSubmit={handleCancellationRequestSubmit}
          loading={cancelRequestLoading}
          requesterLabel={isProcessor ? "Admin" : "Processor or Admin"}
          leadId={leadId || undefined}
        />

        <CancellationRequestSheet
          open={adminCancelOpen}
          onOpenChange={setAdminCancelOpen}
          onSubmit={handleAdminCancelSubmit}
          loading={adminCancelLoading}
          mode="direct"
          leadId={leadId || undefined}
        />

<LeadStatusHistoryDialog
            open={statusHistoryOpen}
            onOpenChange={setStatusHistoryOpen}
            leadId={leadId}
            currentStatus={form.status}
          />

          <UrgentAICheckDialog
            open={urgentCheckOpen}
            onOpenChange={setUrgentCheckOpen}
            leadId={leadId}
            onProceed={handleUrgentProceed}
          />
      </motion.div>
    </div>
  );
};

export default LeadDetailPanel;
