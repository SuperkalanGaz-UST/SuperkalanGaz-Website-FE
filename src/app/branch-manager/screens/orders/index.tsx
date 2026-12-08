'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    AlertTriangle,
    CalendarDays,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    CircleX,
    ClipboardList,
    Clock3,
    FileSearch,
    Plus,
    RefreshCw,
    Search,
    Smartphone,
    Store,
    Truck,
    Edit,
    Clock,
    X,
    UserSearch,
    Loader2
} from 'lucide-react';
import { toast } from 'sonner';
import * as z from 'zod';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { ConfirmActionDialog } from '../../../components/ConfirmActionDialog';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/app/components/ui/select';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { Popover, PopoverTrigger, PopoverContent } from '../../../components/ui/popover';
import { Tabs, TabsList, TabsTrigger } from '../../components/Tabs';
import { Form, FormItem, FormLabel, FormControl, FormMessage, useForm } from '../../components/Form';
import { Input } from '../../components/Input';

import { Pagination } from '../../../components/Pagination';
import { apiFetch, apiErrorMessage, fetchJson } from '../../../lib/api';
import { DeliveryProofViewer } from '../../../components/DeliveryProofViewer';
import { DeliveryRiderLocations } from './DeliveryRiderLocations';
import { operationalLocationLabel, type DispatchRider } from '../../../lib/deliveryRiderLocation';
import { usePortalContainer } from '../../../hooks/usePortalContainer';
import { CYLINDER_SIZES, fetchAssignedLpgPrices, formatPeso, LpgPrice } from '../../../lib/pricing';
import { formatPHMobile, normalizePhMobile, toE164PhMobile } from '../../../lib/phMobile';
import { serviceRequestItems, type ServiceRequestCylinderFields, type ServiceRequestItem } from '../../../lib/serviceRequestItems';
import styles from './screen.module.css';

/**
 * Service Request row as returned by the CRM API (SRD module). The API responds
 * in snake_case; branch scope is derived from the caller's token server-side, so
 * no branch_id is ever sent from here (AGENTS.md §5).
 */
interface SRRow extends ServiceRequestCylinderFields {
    id: string;
    sr_code: string;
    branch_id: string;
    // Link to the CIM customer this request was raised for. null for legacy /
    // pre-CIM walk-ins created before customer linking existed (customerId is
    // optional server-side).
    customer_id: string | null;
    // Human-readable per-track ID (H-00001 / C-00001, migration 0029) resolved
    // server-side from customer_id. null for legacy/unlinked walk-ins.
    customer_code: string | null;
    order_source: 'Mobile App' | 'Walk-in/Phone';
    // 'Under Review' is set when a lost/undelivered cylinder complaint is logged
    // against this request (BM-US-04, story BM-021) — see the Log Complaint action.
    status: 'Pending' | 'Dispatched' | 'En Route' | 'Delivered' | 'Cancelled' | 'Under Review';
    customer_name: string;
    customer_contact: string;
    delivery_address: string;
    unit_price: number | null;
    total_amount: number | null;
    special_instructions: string | null;
    // Assigned rider (Fleet). null until the request is dispatched (SRD dispatch step).
    rider_id: string | null;
    requested_at: string;
    dispatched_at: string | null;
    delivery_offer_expires_at?: string | null;
    in_transit_at: string | null;
    delivered_at: string | null;
    // Delayed-delivery journey (BM-US-02).
    delay_reason: string | null;
    sla_breached: boolean;
    sla_breach_segment: string | null;
    sla_breached_at: string | null;
    created_at: string;
    // LIVE (non-persisted) — see ServiceRequestsService.listWithSlaRisk. Only
    // meaningful for still-in-flight rows; always false once closed (use
    // sla_breached for the permanent record on a Delivered row instead).
    sla_at_risk: boolean;
    sla_at_risk_segment: string | null;
}

/**
 * Customer row from the CIM module (GET /customers, POST /customers). Returned
 * in snake_case; branch scope is token-derived server-side so we never send or
 * read a branch id here. `last_order_date` is null for a customer with no orders
 * yet (e.g. a freshly staff-created one).
 */
interface CustomerRow {
    id: string;
    branch_id: string;
    name: string;
    contact_number: string;
    delivery_address: string;
    registration_source: string;
    account_type: 'household' | 'commercial';
    last_order_date: string | null;
    created_at: string;
}

/**
 * Rider row from the Fleet module (GET /riders). snake_case like the SR rows.
 * Only `Available` riders are assignable; the full roster is fetched once to
 * resolve a dispatched rider_id → display label (a dispatched rider is no
 * longer `Available`, so it won't appear in the assignable list).
 */
interface RiderRow extends DispatchRider {
    branch_id: string;
    created_at: string;
}

// Walk-in/phone intake. The server sets order_source ("Walk-in/Phone"), branchId,
// and status automatically, so those are never sent from the client.
// The customer is chosen via the CIM search / inline-registration block above the
// grid (see selectedCustomer state); these fields hold the order snapshot — they
// stay required and editable even after a customer is autopopulated (BM-025 lets
// the BM override the delivery address without unlinking the customer).
const newRequestSchema = z.object({
    customerName: z.string().min(2, 'Customer name must be at least 2 characters'),
    // Masked to +63 9XX XXX XXXX in the field; valid only when it reduces to a
    // canonical PH mobile. Converted to E.164 via toE164PhMobile on submit.
    customerContact: z.string().refine((v) => normalizePhMobile(v) !== null, 'Enter a valid PH mobile number'),
    deliveryAddress: z.string().min(5, 'Delivery address is required'),
    cylinderSize: z.string().min(1, 'Cylinder size is required'),
    quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1'),
    specialInstructions: z.string().optional(),
});

type NewRequestValues = z.infer<typeof newRequestSchema>;

type EditableServiceRequestItem = Omit<ServiceRequestItem, 'quantity'> & {
    quantity: number | '';
};

const formatRequestedAt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('en-PH', {
        month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(d);
};

const formatLastOrderDate = (iso: string | null) => {
    if (!iso) return 'No previous orders';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'No previous orders';
    return 'Last bought ' + new Intl.DateTimeFormat('en-PH', {
        month: 'short', day: 'numeric', year: 'numeric'
    }).format(d);
};

const getStatusVariant = (status: SRRow['status']) => {
    switch (status) {
        case 'Delivered': return 'success' as const;
        case 'Dispatched': return 'primary' as const;
        case 'En Route': return 'info' as const;
        // Cancellation is a closed state, not an error action. Keeping it
        // neutral avoids making the queue feel like an alert dashboard.
        case 'Cancelled': return 'secondary' as const;
        case 'Pending': return 'warning' as const;
        default: return 'secondary' as const;
    }
};

const requestedDateValue = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/** Open orders the server flags as late (breached) or about to be (at risk). */
const isLateOrAtRisk = (request: SRRow) =>
    (request.status === 'Pending' || request.status === 'Dispatched' || request.status === 'En Route') &&
    (request.sla_breached || request.sla_at_risk);

const getSlaState = (request: SRRow) => {
    if (request.sla_breached) return { label: 'Breached', className: 'slaDanger' };
    if (request.sla_at_risk) return { label: 'At risk', className: 'slaWarning' };
    if (request.delivered_at) return { label: 'On time', className: 'slaSuccess' };
    if (request.dispatched_at) return { label: 'In progress', className: 'slaInfo' };
    return { label: 'Awaiting dispatch', className: 'slaNeutral' };
};

interface OrdersProps {
    /** Set by the Customers screen's "View order history" link — seeds the
     * search box so this screen lands pre-filtered to that customer. Purely an
     * initial value: once here, the BM can edit or clear it like any other
     * manual search. */
    initialSearch?: string | null;
}

export default function Orders({ initialSearch }: OrdersProps = {}) {
    const queryClient = useQueryClient();
    const [mounted, setMounted] = useState(false);
    useEffect(() => { setMounted(true); }, []);

    const [activeTab, setActiveTab] = useState('all');
    const [searchQuery, setSearchQuery] = useState(initialSearch ?? '');
    const [requestedDate, setRequestedDate] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const ITEMS_PER_PAGE = 10;
    // Re-seed if the BM comes back from Customers with a different name — but
    // only follow actual changes, so it doesn't fight the BM's own typing.
    useEffect(() => {
        if (initialSearch) setSearchQuery(initialSearch);
    }, [initialSearch]);

    // Reset pagination when filters change
    useEffect(() => {
        setCurrentPage(1);
    }, [activeTab, searchQuery, requestedDate]);

    const [requests, setRequests] = useState<SRRow[]>([]);
    
    const { data: requestsData, error: queryError, isLoading: requestsLoading, refetch: loadRequests } = useQuery({
        queryKey: ['service-requests'],
        queryFn: () => fetchJson<{ serviceRequests: SRRow[] }>('/service-requests'),
        refetchInterval: 10000,
    });
    
    useEffect(() => {
        if (requestsData?.serviceRequests) setRequests(requestsData.serviceRequests);
    }, [requestsData]);
    
    const error = queryError ? queryError.message : null;
    const loading = requestsLoading;

    const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
    useEffect(() => {
        if (requestsData) setLastRefreshed(new Date());
    }, [requestsData]);

    const [isCreateFormVisible, setIsCreateFormVisible] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [catalogPrices, setCatalogPrices] = useState<LpgPrice[]>([]);
    const [pricesLoading, setPricesLoading] = useState(true);

    // Customer search + inline registration (CIM: BM-024/025/029-032). The chosen
    // customer's id is the only thing sent to link the order; name/contact/address
    // are copied into the order snapshot fields (the zod form) on selection.
    const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
    const [customerSearch, setCustomerSearch] = useState('');
    // null = no search run yet for the current term; [] = searched, no matches.
    const [customerResults, setCustomerResults] = useState<CustomerRow[] | null>(null);
    const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
    const [customerSearchError, setCustomerSearchError] = useState<string | null>(null);
    const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
    const [highlightedCustomerIndex, setHighlightedCustomerIndex] = useState(-1);
    const customerDropdownRef = React.useRef<HTMLDivElement>(null);
    const customerOptionsRef = React.useRef<HTMLDivElement>(null);
    const sortedCustomerResults = [...(customerResults ?? [])]
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    useEffect(() => setHighlightedCustomerIndex(-1), [customerResults, customerSearchLoading, customerSearchError]);

    useEffect(() => {
        if (highlightedCustomerIndex < 0) return;
        customerOptionsRef.current?.querySelectorAll<HTMLElement>('[data-customer-option]')[highlightedCustomerIndex]?.scrollIntoView({ block: 'nearest' });
    }, [highlightedCustomerIndex]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (customerDropdownRef.current && !customerDropdownRef.current.contains(event.target as Node)) {
                setShowCustomerDropdown(false);
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    // Inline "create new customer" sub-form — now surfaced as a modal overlay.
    const [showCreateCustomer, setShowCreateCustomer] = useState(false);
    const [showNewCustomerModal, setShowNewCustomerModal] = useState(false);
    const portalContainer = usePortalContainer(showNewCustomerModal);
    const [newCustomer, setNewCustomer] = useState<{
        name: string;
        contactNumber: string;
        deliveryAddress: string;
        accountType: 'household' | 'commercial' | '';
    }>({ name: '', contactNumber: '', deliveryAddress: '', accountType: '' });
    const [newCustomerErrors, setNewCustomerErrors] = useState<Partial<Record<'name' | 'contactNumber' | 'deliveryAddress' | 'accountType', string>>>({});
    const [creatingCustomer, setCreatingCustomer] = useState(false);

    // Rider assignment / dispatch (Slice 2). Only one row's assign panel is open
    // at a time, so a single selection/dispatch state is enough.
    const { data: rosterData, error: rosterError, isPending: rosterLoading, isFetching: rosterRefreshing, refetch: loadRoster } = useQuery({
        queryKey: ['dispatch-riders'],
        queryFn: ({ signal }) => fetchJson<{ riders: RiderRow[] }>('/riders', { signal }),
        staleTime: 0,
        refetchInterval: 15_000,
        retry: false,
    });
    const rosterMap: Record<string, string> = Object.fromEntries(
        (rosterData?.riders ?? []).map(rider => [rider.id, rider.name]),
    );
    const [availableRiders, setAvailableRiders] = useState<RiderRow[] | null>(null);
    const [ridersLoading, setRidersLoading] = useState(false);
    const [assigningId, setAssigningId] = useState<string | null>(null);
    const [selectedRiderId, setSelectedRiderId] = useState('');
    const [dispatchingId, setDispatchingId] = useState<string | null>(null);
    // Mark-delivered in-flight guard (Slice 3), mirroring dispatchingId: only one
    // row's deliver request runs at a time, so a single id is enough.
    const [deliveringId, setDeliveringId] = useState<string | null>(null);
    const [deliverTarget, setDeliverTarget] = useState<SRRow | null>(null);

    // Pre-dispatch Edit / Cancel (BM-US-07, stories BM-033–037). Only Pending
    // rows expose these; once a request leaves Pending the controls disappear
    // (gated in the Actions cell). Like the assign panel, only one row's editor
    // or cancel panel is open at a time, so single ids/values are enough.
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editValues, setEditValues] = useState({
        deliveryAddress: '',
        items: [] as EditableServiceRequestItem[],
        specialInstructions: '',
    });
    const [editError, setEditError] = useState<string | null>(null);
    const [savingEditId, setSavingEditId] = useState<string | null>(null);
    // Cancel-with-mandatory-reason (BM-036). cancelConfirmId = which row's confirm
    // panel is open; cancellingId = the in-flight POST guard (mirrors dispatchingId).
    const [cancelConfirmId, setCancelConfirmId] = useState<string | null>(null);
    const [cancelReason, setCancelReason] = useState('');
    const [cancelError, setCancelError] = useState<string | null>(null);
    const [cancellingId, setCancellingId] = useState<string | null>(null);

    const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

    // Log a lost/undelivered cylinder complaint (BM-US-04, stories BM-019/020/021
    // combined into one action — see the backend). Available on Dispatched/En
    // Route/Delivered rows only (not Pending — nothing delivered yet to complain
    // about; not Cancelled/Under Review). Mirrors the cancel panel's shape.
    const [logComplaintId, setLogComplaintId] = useState<string | null>(null);
    const [complaintCategory, setComplaintCategory] = useState('lost_cylinder');
    const [complaintDescription, setComplaintDescription] = useState('');
    const [complaintError, setComplaintError] = useState<string | null>(null);
    const [loggingComplaintId, setLoggingComplaintId] = useState<string | null>(null);

    // Reassign the rider on a delayed order (BM-US-02, story BM-010). Reuses
    // availableRiders/selectedRiderId/loadAvailableRiders (same "pick an
    // Available rider" concept the assign panel already uses). Available on
    // Dispatched/En Route rows only (a rider must be assigned).
    const [reassignId, setReassignId] = useState<string | null>(null);
    const [reassignError, setReassignError] = useState<string | null>(null);
    const [reassigningId, setReassigningId] = useState<string | null>(null);

    // Log a delay reason (BM-US-02, story BM-011). Available on any
    // still-in-flight row (Pending/Dispatched/En Route).
    const [delayReasonId, setDelayReasonId] = useState<string | null>(null);
    const [delayReasonCategory, setDelayReasonCategory] = useState('traffic');
    const [delayReasonNote, setDelayReasonNote] = useState('');
    const [loggingDelayReasonId, setLoggingDelayReasonId] = useState<string | null>(null);

    const form = useForm({
        defaultValues: {
            customerName: '', customerContact: '', deliveryAddress: '',
            cylinderSize: '', quantity: '' as number | '', specialInstructions: '',
        },
        schema: newRequestSchema,
    });
    // Additional cylinder sizes on the same walk-in order. The first line stays in
    // the validated form fields; each extra line is one more size + quantity.
    const [extraLines, setExtraLines] = useState<{ cylinderSize: string; quantity: number | '' }[]>([]);
    const [extraLinesError, setExtraLinesError] = useState<string | null>(null);
    const orderLines = [{ cylinderSize: form.values.cylinderSize, quantity: form.values.quantity }, ...extraLines];
    const chosenSizes = new Set(orderLines.map(line => line.cylinderSize).filter(Boolean));
    const sortedCatalogPrices = [...catalogPrices].sort((a, b) => parseFloat(a.cylinder_size) - parseFloat(b.cylinder_size));
    // Live order total across every line (prices are still snapshotted server-side
    // at creation). Shown only once every line has a priced size and a quantity.
    const linePrices = orderLines.map(line => {
        const price = catalogPrices.find(p => p.cylinder_size === line.cylinderSize);
        return price && typeof line.quantity === 'number' && line.quantity > 0 ? price.unit_price * line.quantity : null;
    });
    const newRequestTotal = linePrices.every(value => value !== null)
        ? linePrices.reduce<number>((sum, value) => sum + (value ?? 0), 0)
        : null;
    // Mirrors the API's edit pricing: sizes already on the order keep their
    // recorded price, newly chosen sizes use today's catalog price.
    const editTotal = (req: SRRow) => {
        const recorded = serviceRequestItems(req);
        let total = 0;
        for (const item of editValues.items) {
            const price = recorded.find(line => line.cylinder_size === item.cylinder_size)?.unit_price
                ?? catalogPrices.find(p => p.cylinder_size === item.cylinder_size)?.unit_price;
            if (price == null || typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity < 1) return null;
            total += price * item.quantity;
        }
        return total;
    };
    // "Create & start another" keeps the intake form open after a save.
    const startAnotherRef = useRef(false);
    const updateExtraLine = (index: number, change: Partial<{ cylinderSize: string; quantity: number | '' }>) => {
        setExtraLines(lines => lines.map((line, i) => (i === index ? { ...line, ...change } : line)));
        setExtraLinesError(null);
    };

    // Debounced customer search (BM-024). Fires only when the trimmed term is >= 2
    // chars (the API 400s below that) and never while a customer is already locked
    // in. The 300ms timer is cleared on each keystroke so we issue at most one
    // request per pause, not one per character.
    useEffect(() => {
        if (selectedCustomer) return;
        const term = customerSearch.trim();
        if (term.length < 2) {
            setCustomerResults(null);
            setCustomerSearchError(null);
            setCustomerSearchLoading(false);
            return;
        }
        setCustomerSearchLoading(true);
        const handle = setTimeout(async () => {
            try {
                const res = await apiFetch(`/customers?search=${encodeURIComponent(term)}`);
                const data = await res.json();
                if (!res.ok) throw new Error(apiErrorMessage(data, 'Failed to search customers'));
                setCustomerResults(data.customers as CustomerRow[]);
                setCustomerSearchError(null);
            } catch (err) {
                const message = err instanceof Error ? err.message : 'Failed to search customers';
                setCustomerSearchError(message);
                setCustomerResults([]);
                toast.error(message);
            } finally {
                setCustomerSearchLoading(false);
            }
        }, 300);
        return () => clearTimeout(handle);
    }, [customerSearch, selectedCustomer]);

    // Copy a customer into the order snapshot fields + record the link (BM-025/032).
    // Used by both "select existing result" and "create new → return pre-populated".
    const selectCustomer = (customer: CustomerRow) => {
        setSelectedCustomer(customer);
        form.setValues(prev => ({
            ...prev,
            customerName: customer.name,
            // API stores E.164 (+639XXXXXXXXX); mask it for the display field so it
            // shows +63 9XX XXX XXXX (never dump raw E.164 into the masked input).
            customerContact: formatPHMobile(customer.contact_number),
            deliveryAddress: customer.delivery_address,
        }));
        // Pass the new value explicitly — form.values is still the stale snapshot
        // at this point since setValues is async, so validateField(name) would read
        // the old empty string and keep the error on screen.
        form.validateField('customerName', customer.name);
        setCustomerSearch('');
        setCustomerResults(null);
        setCustomerSearchError(null);
        setShowCreateCustomer(false);
        setShowCustomerDropdown(false);
    };

    // Unlink the current customer and clear the fields that were auto-filled from
    // the customer record. Cylinder size, quantity, and special instructions are
    // left untouched — those are order-level choices, not customer-level data.
    const clearSelectedCustomer = () => {
        setSelectedCustomer(null);
        setCustomerResults(null);
        setCustomerSearch('');
        setShowCreateCustomer(false);
        form.setValues(prev => ({
            ...prev,
            customerName: '',
            customerContact: '',
            deliveryAddress: '',
        }));
    };

    // Open the new-customer modal, pre-filling the name with whatever was typed.
    const openCreateCustomer = () => {
        setNewCustomer({ name: customerSearch.trim(), contactNumber: '', deliveryAddress: '', accountType: '' });
        setNewCustomerErrors({});
        setShowCustomerDropdown(false);
        setShowNewCustomerModal(true);
    };

    // Register a new customer (BM-031) then return to the intake pre-populated
    // (BM-032). registration_source is server-set ("staff-created"), so not sent.
    const handleCreateCustomer = async () => {
        const errors: typeof newCustomerErrors = {};
        if (!newCustomer.name.trim()) errors.name = 'Name is required';
        if (normalizePhMobile(newCustomer.contactNumber) === null) errors.contactNumber = 'Enter a valid PH mobile number';
        if (!newCustomer.deliveryAddress.trim()) errors.deliveryAddress = 'Delivery address is required';
        if (!newCustomer.accountType) errors.accountType = 'Please select a loyalty program';
        setNewCustomerErrors(errors);
        if (Object.keys(errors).length > 0) return;

        // Send canonical E.164 (server validates ^\+639\d{9}$), not the masked
        // display string. Guard is belt-and-suspenders: validation above already
        // rejected anything toE164PhMobile can't convert.
        const contactE164 = toE164PhMobile(newCustomer.contactNumber);
        if (!contactE164) {
            setNewCustomerErrors({ ...errors, contactNumber: 'Enter a valid PH mobile number' });
            return;
        }

        setCreatingCustomer(true);
        try {
            const res = await apiFetch('/customers', {
                method: 'POST',
                body: JSON.stringify({
                    name: newCustomer.name.trim(),
                    contactNumber: contactE164,
                    deliveryAddress: newCustomer.deliveryAddress.trim(),
                    accountType: newCustomer.accountType,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(apiErrorMessage(data, 'Failed to register customer'));
            toast.success('Customer registered.', { className: 'crm-toast--compact' });
            // Close the modal, autopopulate the order, and link the id (BM-032).
            selectCustomer(data.customer as CustomerRow);
            setShowNewCustomerModal(false);
        setNewCustomer({ name: '', contactNumber: '', deliveryAddress: '', accountType: '' });
            setNewCustomerErrors({});
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to register customer');
        } finally {
            setCreatingCustomer(false);
        }
    };

    // Reset the whole intake (order form + customer flow) back to empty.
    const resetIntake = () => {
        form.setValues({
            customerName: '', customerContact: '', deliveryAddress: '',
            cylinderSize: '', quantity: '', specialInstructions: '',
        });
        setExtraLines([]);
        setExtraLinesError(null);
        setSelectedCustomer(null);
        setCustomerSearch('');
        setCustomerResults(null);
        setCustomerSearchError(null);
        setShowCreateCustomer(false);
        setShowNewCustomerModal(false);
        setNewCustomer({ name: '', contactNumber: '', deliveryAddress: '', accountType: '' });
        setNewCustomerErrors({});
    };



    useEffect(() => {
        let active = true;
        fetchAssignedLpgPrices()
            .then(prices => {
                if (active) setCatalogPrices(prices);
            })
            .catch(err => {
                if (active) toast.error(err instanceof Error ? err.message : 'Failed to load LPG prices');
            })
            .finally(() => {
                if (active) setPricesLoading(false);
            });
        return () => { active = false; };
    }, []);

    // Fetch the assignable (Available) riders when a row's assign panel opens.
    const loadAvailableRiders = useCallback(async () => {
        setRidersLoading(true);
        try {
            const res = await apiFetch('/riders?status=Available');
            const data = await res.json();
            if (!res.ok) throw new Error(apiErrorMessage(data, 'Failed to load riders'));
            setAvailableRiders(data.riders as RiderRow[]);
        } catch (err) {
            setAvailableRiders([]);
            toast.error(err instanceof Error ? err.message : 'Failed to load riders');
        } finally {
            setRidersLoading(false);
        }
    }, []);

    const openAssign = (id: string) => {
        closeAllPanels();
        setAssigningId(id);
        setSelectedRiderId('');
        setAvailableRiders(null); // reset so the panel shows "Loading…" not a stale list
        loadAvailableRiders();
    };

    const closeAssign = () => {
        setAssigningId(null);
        setSelectedRiderId('');
    };

    const handleDispatch = async (requestId: string) => {
        if (!selectedRiderId) return;
        setDispatchingId(requestId);
        try {
            const res = await apiFetch(`/service-requests/${requestId}/dispatch`, {
                method: 'POST',
                body: JSON.stringify({ riderId: selectedRiderId }),
            });
            const data = await res.json();
            if (!res.ok) {
                // 409: another user already dispatched this — reconcile the queue.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'The request changed. Refresh and try again.'));
                    closeAssign();
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 "Rider is not assignable" (rider no longer Available) and
                // malformed-uuid errors are surfaced as-is from the API.
                toast.error(apiErrorMessage(data, 'Could not send delivery offer'));
                return;
            }
            toast.success('Offer sent. Dispatch starts when the Delivery Rider accepts.');
            closeAssign();
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not send delivery offer');
        } finally {
            setDispatchingId(null);
        }
    };

    // Manual completion is reserved for Walk-in/Phone requests without a rider.
    // Assigned deliveries are completed with proof from the rider app.
    const handleDeliver = async (requestId: string) => {
        const request = requests.find((row) => row.id === requestId);
        if (!request || request.order_source !== 'Walk-in/Phone' || request.rider_id !== null || deliveringId) return;
        setDeliveringId(requestId);
        try {
            const res = await apiFetch(`/service-requests/${requestId}/deliver`, { method: 'POST' });
            const data = await res.json();
            if (!res.ok) {
                // 409: no longer out for delivery (already delivered / cancelled / lost
                // race). Reconcile the queue so the row reflects its true state.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'Service request is not out for delivery'));
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 malformed-uuid and any other error surfaced as-is from the API.
                toast.error(apiErrorMessage(data, 'Failed to mark request delivered'));
                return;
            }
            toast.success('Request marked as delivered.');
            // Refresh the queue and the rider display map: the rider is now Available.
            await Promise.all([loadRequests(), loadRoster()]);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to mark request delivered');
        } finally {
            setDeliveringId(null);
        }
    };

    // --- Pre-dispatch Edit (BM-035) -------------------------------------------
    // Open the inline editor for a Pending row, pre-filled from its current
    // snapshot. Editable fields are order details only — never customer identity
    // /contact. Opening the editor closes any assign/cancel panel on the same row.
    const openEdit = (req: SRRow) => {
        closeAllPanels();
        setEditingId(req.id);
        setEditValues({
            deliveryAddress: req.delivery_address,
            items: serviceRequestItems(req),
            specialInstructions: req.special_instructions ?? '',
        });
        setEditError(null);
    };

    const closeEdit = () => {
        setEditingId(null);
        setEditError(null);
    };

    const updateEditItem = (index: number, change: Partial<EditableServiceRequestItem>) => {
        setEditValues(current => ({
            ...current,
            items: current.items.map((item, i) => i === index ? { ...item, ...change } : item),
        }));
    };

    const handleSaveEdit = async (req: SRRow) => {
        // Build a diff of only the changed fields — the API requires ≥1 field and
        // we must not resend unchanged values. Trim text before comparing/sending.
        const nextAddress = editValues.deliveryAddress.trim();
        const nextInstructions = editValues.specialInstructions.trim();
        const currentInstructions = req.special_instructions ?? '';

        if (editValues.items.some(item => typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity < 1)) {
            setEditError('Each cylinder quantity must be at least 1.');
            return;
        }

        const changes: {
            deliveryAddress?: string;
            cylinderSize?: string;
            quantity?: number;
            items?: { cylinderSize: string; quantity: number }[];
            specialInstructions?: string;
        } = {};
        if (nextAddress !== req.delivery_address) changes.deliveryAddress = nextAddress;
        const currentItems = serviceRequestItems(req);
        const itemsChanged = editValues.items.length !== currentItems.length ||
            editValues.items.some((item, index) => item.cylinder_size !== currentItems[index].cylinder_size ||
                item.quantity !== currentItems[index].quantity);
        if (itemsChanged && currentItems.length === 1 && editValues.items.length === 1) {
            const [item] = editValues.items;
            if (item.cylinder_size !== req.cylinder_size) changes.cylinderSize = item.cylinder_size;
            if (item.quantity !== req.quantity) changes.quantity = Number(item.quantity);
        } else if (itemsChanged) {
            changes.items = editValues.items.map(({ cylinder_size, quantity }) => ({ cylinderSize: cylinder_size, quantity: Number(quantity) }));
        }
        // Empty string is an allowed value here (clears the note); only include it
        // when it actually differs from the current value.
        if (nextInstructions !== currentInstructions) changes.specialInstructions = nextInstructions;

        if (new Set(editValues.items.map(item => item.cylinder_size)).size !== editValues.items.length) {
            setEditError('Choose a different cylinder size for each item.');
            return;
        }
        if ('deliveryAddress' in changes && changes.deliveryAddress === '') {
            setEditError('Delivery address is required.');
            return;
        }
        if (Object.keys(changes).length === 0) {
            setEditError('Change at least one field before saving.');
            return;
        }

        setEditError(null);
        setSavingEditId(req.id);
        try {
            const res = await apiFetch(`/service-requests/${req.id}`, {
                method: 'PATCH',
                body: JSON.stringify(changes),
            });
            const data = await res.json();
            if (!res.ok) {
                // 409: someone dispatched this request first (BM-034/037 race) — the
                // edit is no longer allowed, so surface the message AND reconcile.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'Cannot edit: request already dispatched'));
                    closeEdit();
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 (invalid field / quantity<1 / non-uuid) and others surfaced as-is.
                toast.error(apiErrorMessage(data, 'Failed to update request'));
                return;
            }
            toast.success('Service request updated.', { className: 'crm-toast--compact' });
            void queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
            closeEdit();
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to update request');
        } finally {
            setSavingEditId(null);
        }
    };

    // --- Pre-dispatch Cancel (BM-036) -----------------------------------------
    const openCancel = (id: string) => {
        closeAllPanels();
        setCancelConfirmId(id);
        setCancelReason('');
        setCancelError(null);
    };

    const closeCancel = () => {
        setCancelConfirmId(null);
        setCancelReason('');
        setCancelError(null);
    };

    const handleCancelOrder = async (id: string) => {
        // A reason is mandatory (BM-036); block submit client-side when empty.
        const reason = cancelReason.trim();
        if (!reason) {
            setCancelError('A cancellation reason is required.');
            return;
        }
        setCancelError(null);
        setCancellingId(id);
        try {
            const res = await apiFetch(`/service-requests/${id}/cancel`, {
                method: 'POST',
                body: JSON.stringify({ reason }),
            });
            const data = await res.json();
            if (!res.ok) {
                // 409: already dispatched first (race) — surface + reconcile the queue.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'Cannot cancel: request already dispatched'));
                    closeCancel();
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 (missing reason / non-uuid) and others surfaced as-is.
                toast.error(apiErrorMessage(data, 'Failed to cancel request'));
                return;
            }
            toast.success('Service request cancelled.');
            void queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
            closeCancel();
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to cancel request');
        } finally {
            setCancellingId(null);
        }
    };

    const openLogComplaint = (id: string) => {
        closeAllPanels();
        setLogComplaintId(id);
        setComplaintCategory('lost_cylinder');
        setComplaintDescription('');
        setComplaintError(null);
    };

    const closeLogComplaint = () => {
        setLogComplaintId(null);
        setComplaintDescription('');
        setComplaintError(null);
    };

    const handleLogComplaint = async (id: string) => {
        const description = complaintDescription.trim();
        if (!description) {
            setComplaintError('A description is required.');
            return;
        }
        setComplaintError(null);
        setLoggingComplaintId(id);
        try {
            const res = await apiFetch('/csat/incidents', {
                method: 'POST',
                body: JSON.stringify({
                    serviceRequestId: id,
                    category: complaintCategory,
                    description,
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                // 409: the request's status changed before the complaint could be
                // logged (race) — surface + reconcile the queue.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'Request status changed  — please retry'));
                    closeLogComplaint();
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 (ineligible status / missing description) surfaced as-is.
                toast.error(apiErrorMessage(data, 'Failed to log complaint'));
                return;
            }
            toast.success('Complaint logged — request marked Under Review.');
            closeLogComplaint();
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to log complaint');
        } finally {
            setLoggingComplaintId(null);
        }
    };

    // Closes every inline row panel across every row. Called at the top of
    // every open* function below (and above) so opening any ONE panel always
    // closes whichever other panel — on this row or a different one — was open,
    // keeping exactly one expanded row at a time table-wide.
    const closeAllPanels = () => {
        closeAssign();
        closeEdit();
        closeCancel();
        closeLogComplaint();
        closeReassign();
        closeDelayReason();
        setExpandedRowId(null);
    };

    // --- Reassign the rider on a delayed order (BM-US-02, story BM-010) -------
    const openReassign = (id: string) => {
        closeAllPanels();
        setReassignId(id);
        setSelectedRiderId('');
        setAvailableRiders(null); // reset so the panel shows "Loading…" not a stale list
        loadAvailableRiders();
        setReassignError(null);
    };

    const closeReassign = () => {
        setReassignId(null);
        setReassignError(null);
    };

    const handleReassign = async (id: string) => {
        if (!selectedRiderId) {
            setReassignError('Select a Delivery Rider.');
            return;
        }
        setReassignError(null);
        setReassigningId(id);
        try {
            const res = await apiFetch(`/service-requests/${id}/reassign`, {
                method: 'POST',
                body: JSON.stringify({ riderId: selectedRiderId }),
            });
            const data = await res.json();
            if (!res.ok) {
                // 409: a concurrent reassign/deliver already won — reconcile the queue.
                if (res.status === 409) {
                    toast.error(apiErrorMessage(data, 'Request changed  — please retry'));
                    closeReassign();
                    await loadRequests();
                    return;
                }
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                // 400 (not out for delivery / rider not assignable / same rider).
                toast.error(apiErrorMessage(data, 'Could not offer reassignment'));
                return;
            }
            toast.success('Reassignment offered. The current delivery stays with its Delivery Rider until acceptance.');
            closeReassign();
            await Promise.all([loadRequests(), loadRoster()]);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not offer reassignment');
        } finally {
            setReassigningId(null);
        }
    };

    // --- Log a delay reason (BM-US-02, story BM-011) --------------------------
    const openDelayReason = (id: string) => {
        closeAllPanels();
        setDelayReasonId(id);
        setDelayReasonCategory('traffic');
        setDelayReasonNote('');
    };

    const closeDelayReason = () => {
        setDelayReasonId(null);
        setDelayReasonNote('');
    };

    const handleLogDelayReason = async (id: string) => {
        setLoggingDelayReasonId(id);
        try {
            const res = await apiFetch(`/service-requests/${id}/delay-reason`, {
                method: 'POST',
                body: JSON.stringify({
                    reasonCategory: delayReasonCategory,
                    note: delayReasonNote.trim() || undefined,
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                if (res.status === 404) {
                    toast.error('Request not found');
                    return;
                }
                toast.error(apiErrorMessage(data, 'Failed to log delay reason'));
                return;
            }
            toast.success('Delay reason logged.');
            closeDelayReason();
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to log delay reason');
        } finally {
            setLoggingDelayReasonId(null);
        }
    };

    const onSubmit = async (values: NewRequestValues) => {
        // Convert the masked display value (+63 9XX XXX XXXX, with spaces) to
        // canonical E.164 before sending; the server validates ^\+639\d{9}$ and
        // 400s on the spaced form. Guard is defensive — zod's refine already
        // gated submit on the same normalizePhMobile check.
        const contactE164 = toE164PhMobile(values.customerContact);
        if (!contactE164) {
            form.validateField('customerContact');
            return;
        }
        // The first line is validated by the form schema; extra lines are checked
        // here. The API re-validates every line and prices it from the catalog.
        if (extraLines.some(line => !line.cylinderSize || typeof line.quantity !== 'number' || line.quantity < 1)) {
            setExtraLinesError('Choose a size and a quantity of at least 1 for every added cylinder.');
            return;
        }
        if (new Set([values.cylinderSize, ...extraLines.map(line => line.cylinderSize)]).size !== extraLines.length + 1) {
            setExtraLinesError('List each cylinder size only once.');
            return;
        }
        const cylinderPayload = extraLines.length === 0
            ? { cylinderSize: values.cylinderSize, quantity: values.quantity }
            : {
                items: [
                    { cylinderSize: values.cylinderSize, quantity: values.quantity },
                    ...extraLines.map(line => ({ cylinderSize: line.cylinderSize, quantity: Number(line.quantity) })),
                ],
            };
        setSubmitting(true);
        try {
            const res = await apiFetch('/service-requests', {
                method: 'POST',
                body: JSON.stringify({
                    customerName: values.customerName,
                    customerContact: contactE164,
                    deliveryAddress: values.deliveryAddress,
                    ...cylinderPayload,
                    // Link the order to the selected/created CIM customer. Optional
                    // server-side: if the BM somehow has no customer selected, the
                    // snapshot-only path still works (pre-CIM behaviour preserved).
                    ...(selectedCustomer ? { customerId: selectedCustomer.id } : {}),
                    // Only send special instructions when the operator actually entered some.
                    ...(values.specialInstructions ? { specialInstructions: values.specialInstructions } : {}),
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(apiErrorMessage(data, 'Failed to create service request'));
            toast.success('Walk-in/phone service request created.', { className: 'crm-toast--compact' });
            void queryClient.invalidateQueries({ queryKey: ['stock-levels'] });
            resetIntake();
            if (!startAnotherRef.current) setIsCreateFormVisible(false);
            await loadRequests();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to create service request');
        } finally {
            setSubmitting(false);
        }
    };

    const filteredRequests = requests.filter(r => {
        const matchesTab =
            activeTab === 'all' ||
            (activeTab === 'pending' && r.status === 'Pending') ||
            (activeTab === 'transit' && (r.status === 'Dispatched' || r.status === 'En Route')) ||
            (activeTab === 'completed' && r.status === 'Delivered') ||
            (activeTab === 'cancelled' && r.status === 'Cancelled') ||
            (activeTab === 'under-review' && r.status === 'Under Review') ||
            (activeTab === 'late' && isLateOrAtRisk(r));

        const q = searchQuery.toLowerCase();
        const matchesSearch =
            r.sr_code.toLowerCase().includes(q) ||
            (r.customer_code ?? '').toLowerCase().includes(q) ||
            r.customer_name.toLowerCase().includes(q) ||
            r.customer_contact.toLowerCase().includes(q);
        const matchesRequestedDate = !requestedDate || requestedDateValue(r.requested_at) === requestedDate;

        return matchesTab && matchesSearch && matchesRequestedDate;
    });
    // Late first, then at risk, oldest request first within each.
    if (activeTab === 'late') {
        filteredRequests.sort((a, b) =>
            Number(b.sla_breached) - Number(a.sla_breached) || a.requested_at.localeCompare(b.requested_at));
    }
    const lateCount = requests.filter(isLateOrAtRisk).length;

    const totalPages = Math.ceil(filteredRequests.length / ITEMS_PER_PAGE);
    const paginatedRequests = filteredRequests.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

    const summaryMetrics = [
        {
            label: 'Total Orders',
            value: requests.length,
            helper: 'Includes cancellations',
            icon: ClipboardList,
            tone: 'blue',
        },
        {
            label: 'Pending',
            value: requests.filter((request) => request.status === 'Pending').length,
            helper: 'Awaiting processing',
            icon: Clock3,
            tone: 'amber',
        },
        {
            label: 'In transit',
            value: requests.filter((request) => request.status === 'Dispatched' || request.status === 'En Route').length,
            helper: 'On the way',
            icon: Truck,
            tone: 'blue',
        },
        {
            label: 'Completed',
            value: requests.filter((request) => request.status === 'Delivered').length,
            helper: 'Successfully delivered',
            icon: CheckCircle2,
            tone: 'green',
        },
        {
            label: 'Cancelled',
            value: requests.filter((request) => request.status === 'Cancelled').length,
            helper: 'Closed without delivery',
            icon: CircleX,
            tone: 'neutral',
        },
        {
            label: 'Under Review',
            value: requests.filter((request) => request.status === 'Under Review').length,
            helper: 'Incident logged',
            icon: FileSearch,
            tone: 'amber',
        },
    ] as const;

    if (!mounted) {
        return <div style={{ minHeight: '100vh', backgroundColor: 'var(--background)' }} />;
    }

    return (
        <>
            {/* The title remains in the shared header. This is only the page-level
                action row, so the existing header and sidebar stay unchanged. */}
            <div className={styles.pageHeader}>
                {lastRefreshed && (
                    <span className={styles.updatedLabel}>
                        Updated {lastRefreshed.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
                    </span>
                )}
                {!isCreateFormVisible && (
                    <Button
                        variant="primary"
                        className={styles.newRequestButton}
                        onClick={() => { resetIntake(); setIsCreateFormVisible(true); }}
                    >
                        <Plus size={16} strokeWidth={2.25} />
                        New Request
                    </Button>
                )}
            </div>

            {isCreateFormVisible && (
                <div className={styles.card}>
                    <div className={styles.cardHeaderFlex}>
                        <h2 className={styles.cardTitle}>New Walk-in / Phone Request</h2>
                        <Button variant="ghost" size="sm" onClick={() => { resetIntake(); setIsCreateFormVisible(false); }}>Cancel</Button>
                    </div>
                    <div className={styles.cardBody}>
                        <Form {...form}>
                            <form onSubmit={form.handleSubmit(onSubmit)} className={styles.orderForm}>
                                {/* New customer creation is now a modal — see portal below */}
                                <div className={styles.formGrid}>
                                    <FormItem name="customerName">
                                        <FormLabel>Customer</FormLabel>
                                        <FormControl>
                                            <div style={{ position: 'relative' }} ref={customerDropdownRef}>
                                                {selectedCustomer ? (
                                                    <div className={styles.customerChip}>
                                                        <span style={{ fontWeight: 500, fontSize: '0.875rem' }}>{selectedCustomer.name}</span>
                                                        <button type="button" className={styles.customerChipClose} onClick={clearSelectedCustomer}>
                                                            <X size={14} />
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <Input placeholder="Search existing customer or type new name..." value={customerSearch}
                                                        onChange={e => {
                                                            setCustomerSearch(e.target.value);
                                                             setHighlightedCustomerIndex(-1);
                                                            form.setValues(p => ({ ...p, customerName: e.target.value }));
                                                            if (form.errors.customerName) form.validateField('customerName', e.target.value);
                                                            setShowCustomerDropdown(true);
                                                        }}
                                                        onFocus={() => setShowCustomerDropdown(true)}
                                                        onBlur={() => form.validateField('customerName')}
                                                        onKeyDown={e => {
                                                            const results = !customerSearchLoading && !customerSearchError && customerSearch.trim().length >= 2 ? sortedCustomerResults : [];
                                                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                                                e.preventDefault();
                                                                setShowCustomerDropdown(true);
                                                                setHighlightedCustomerIndex(current => current < 0
                                                                    ? (e.key === 'ArrowDown' ? 0 : results.length)
                                                                    : (current + (e.key === 'ArrowDown' ? 1 : results.length)) % (results.length + 1));
                                                            } else if (e.key === 'Enter') {
                                                                e.preventDefault();
                                                                if (showCustomerDropdown && highlightedCustomerIndex >= 0) {
                                                                    if (highlightedCustomerIndex === results.length) openCreateCustomer();
                                                                    else if (results[highlightedCustomerIndex]) selectCustomer(results[highlightedCustomerIndex]);
                                                                }
                                                            } else if (e.key === 'Escape') {
                                                                setShowCustomerDropdown(false);
                                                                setHighlightedCustomerIndex(-1);
                                                            }
                                                        }} />
                                                )}
                                                {showCustomerDropdown && !selectedCustomer && (
                                                    <div className={styles.customerDropdown}>
                                                        <div ref={customerOptionsRef} className={!customerSearchLoading && !customerSearchError && customerSearch.trim().length >= 2 && sortedCustomerResults.length > 0 ? styles.customerDropdownResults : undefined}>
                                                        {customerSearch.trim().length > 0 && customerSearch.trim().length < 2 ? (
                                                            <div style={{ padding: '0.5rem', fontSize: '0.8125rem', color: 'var(--muted-foreground)' }}>Type at least 2 characters to search.</div>
                                                        ) : customerSearchLoading ? (
                                                            <div style={{ padding: '0.75rem', fontSize: '0.8125rem', color: 'var(--muted-foreground)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}>
                                                                <Loader2 size={16} className={styles.spin} /> Searching…
                                                            </div>
                                                        ) : customerSearchError ? (
                                                            <div style={{ padding: '0.5rem', fontSize: '0.8125rem', color: '#dc2626' }}>{customerSearchError}</div>
                                                        ) : customerResults && customerResults.length > 0 ? (
                                                            <>
                                                                {sortedCustomerResults.map((c, index) => (
                                                                    <div key={c.id} data-customer-option className={styles.customerDropdownItem} data-active={highlightedCustomerIndex === index} onMouseDown={() => selectCustomer(c)}>
                                                                        <span className={styles.customerDropdownName}>{c.name}</span>
                                                                        <span className={styles.customerDropdownMeta}>
                                                                            {c.contact_number}{c.last_order_date && !Number.isNaN(new Date(c.last_order_date).getTime()) ? ` · ${formatLastOrderDate(c.last_order_date)}` : ''}
                                                                        </span>
                                                                    </div>
                                                                ))}
                                                            </>
                                                        ) : customerResults !== null ? (
                                                            <div style={{
                                                                display: 'flex', flexDirection: 'column', alignItems: 'center',
                                                                padding: '1.25rem 1rem', gap: '0.5rem',
                                                                border: '1px solid var(--border)', borderRadius: '0.5rem',
                                                                margin: '0.25rem',
                                                            }}>
                                                                <UserSearch size={28} style={{ color: 'var(--muted-foreground)', opacity: 0.45 }} />
                                                                <p style={{ fontSize: '0.8125rem', color: 'var(--muted-foreground)', textAlign: 'center', margin: 0 }}>
                                                                    No customer found for <strong>&ldquo;{customerSearch.trim()}&rdquo;</strong>.
                                                                </p>
                                                            </div>
                                                        ) : null}
                                                        </div>
                                                        {!customerSearchLoading && !customerSearchError && customerSearch.trim().length >= 2 && sortedCustomerResults.length > 0 && (
                                                            <div className={styles.customerDropdownDivider} />
                                                        )}
                                                        <Button
                                                            type="button"
                                                            variant="primary"
                                                            size="sm"
                                                            data-customer-option
                                                            className={styles.customerDropdownCreate}
                                                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '8px 12px', gap: '8px', outline: highlightedCustomerIndex === (!customerSearchLoading && !customerSearchError && customerSearch.trim().length >= 2 ? customerResults?.length ?? 0 : 0) ? '2px solid currentColor' : undefined }}
                                                            onMouseDown={(e: React.MouseEvent) => { e.preventDefault(); setShowCustomerDropdown(false); openCreateCustomer(); }}
                                                        >
                                                            <Plus size={14} />
                                                            <span className={styles.customerDropdownCreateLabel}>Create new customer</span>
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                        </FormControl>
                                        <FormMessage />
                                        {!selectedCustomer && (
                                            <p style={{ fontSize: '0.75rem', color: 'var(--muted-foreground)', marginTop: '0.2rem' }}>
                                                Search for an existing customer, or register a new one.
                                            </p>
                                        )}
                                    </FormItem>
                                    <FormItem name="customerContact">
                                        <FormLabel>Contact Number</FormLabel>
                                        <FormControl>
                                            <Input placeholder="+63 9XX XXX XXXX" value={form.values.customerContact}
                                                onChange={e => form.setValues(p => ({ ...p, customerContact: formatPHMobile(e.target.value) }))}
                                                onBlur={() => form.validateField('customerContact')} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                    <FormItem name="deliveryAddress">
                                        <FormLabel>Delivery Address</FormLabel>
                                        <FormControl>
                                            <Input placeholder="123 Mabini St, Makati" value={form.values.deliveryAddress}
                                                onChange={e => form.setValues(p => ({ ...p, deliveryAddress: e.target.value }))}
                                                onBlur={() => form.validateField('deliveryAddress')} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                </div>
                                <div className={styles.formGrid}>
                                    <FormItem name="cylinderSize">
                                        <FormLabel htmlFor="new-request-cylinder">Cylinder Size</FormLabel>
                                        <Select value={form.values.cylinderSize} onValueChange={(val: string) => { form.setValues(prev => ({ ...prev, cylinderSize: val })); form.validateField('cylinderSize', val); }}>
                                            <FormControl>
                                                <SelectTrigger id="new-request-cylinder"><SelectValue placeholder="Select size..." /></SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                {sortedCatalogPrices
                                                    .filter(price => price.cylinder_size === form.values.cylinderSize || !extraLines.some(line => line.cylinderSize === price.cylinder_size))
                                                    .map(price => (
                                                    <SelectItem key={price.id} value={price.cylinder_size}>
                                                        {price.cylinder_size} — {formatPeso(price.unit_price)}
                                                    </SelectItem>
                                                ))}
                                                {!pricesLoading && catalogPrices.length === 0 && (
                                                    <SelectItem value="unavailable" disabled>Prices unavailable</SelectItem>
                                                )}
                                            </SelectContent>
                                        </Select>
                                        <FormMessage />
                                    </FormItem>
                                    <FormItem name="quantity">
                                        <FormLabel htmlFor="new-request-quantity">Quantity</FormLabel>
                                        <FormControl>
                                            <Input id="new-request-quantity" type="number" min="1" value={form.values.quantity}
                                                onChange={e => {
                                                    // Keep an empty field empty while typing; the schema enforces >= 1 on blur/submit.
                                                    const n = e.target.value === '' ? '' : parseInt(e.target.value, 10);
                                                    form.setValues(p => ({ ...p, quantity: n }));
                                                }}
                                                onBlur={() => form.validateField('quantity')} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                    <FormItem name="specialInstructions">
                                        <FormLabel>Special Instructions (optional)</FormLabel>
                                        <FormControl>
                                            <Input placeholder="e.g. Leave at guardhouse" value={form.values.specialInstructions}
                                                onChange={e => form.setValues(p => ({ ...p, specialInstructions: e.target.value }))} />
                                        </FormControl>
                                        <FormMessage />
                                    </FormItem>
                                </div>
                                {extraLines.map((line, index) => (
                                    <div key={index} className={styles.extraCylinderRow}>
                                        <div className={styles.editorField}>
                                            <label className={styles.fieldLabel} htmlFor={`new-request-cylinder-${index + 2}`}>Cylinder Size {index + 2}</label>
                                            <Select value={line.cylinderSize} onValueChange={(val: string) => updateExtraLine(index, { cylinderSize: val })}>
                                                <SelectTrigger id={`new-request-cylinder-${index + 2}`}><SelectValue placeholder="Select size..." /></SelectTrigger>
                                                <SelectContent>
                                                    {sortedCatalogPrices
                                                        .filter(price => price.cylinder_size === line.cylinderSize || !chosenSizes.has(price.cylinder_size))
                                                        .map(price => (
                                                        <SelectItem key={price.id} value={price.cylinder_size}>
                                                            {price.cylinder_size} — {formatPeso(price.unit_price)}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className={styles.editorField}>
                                            <label className={styles.fieldLabel} htmlFor={`new-request-quantity-${index + 2}`}>Quantity</label>
                                            <Input id={`new-request-quantity-${index + 2}`} type="number" min="1" value={line.quantity}
                                                onChange={e => updateExtraLine(index, { quantity: e.target.value === '' ? '' : parseInt(e.target.value, 10) })} />
                                        </div>
                                        <Button type="button" variant="ghost" size="sm" className={styles.removeCylinderBtn}
                                            aria-label={`Remove cylinder ${index + 2}`}
                                            onClick={() => { setExtraLines(lines => lines.filter((_, i) => i !== index)); setExtraLinesError(null); }}>
                                            <X size={16} />
                                        </Button>
                                    </div>
                                ))}
                                {extraLinesError && <p className={styles.extraCylinderError} role="alert">{extraLinesError}</p>}
                                {chosenSizes.size < catalogPrices.length && extraLines.length + 1 < catalogPrices.length && (
                                    <Button type="button" variant="outline" size="sm" className={styles.addCylinderBtn}
                                        onClick={() => { setExtraLines(lines => [...lines, { cylinderSize: '', quantity: '' }]); setExtraLinesError(null); }}>
                                        <Plus size={16} /> Add another cylinder
                                    </Button>
                                )}
                                <div className={styles.formFooter}>
                                    {!selectedCustomer && (
                                        <span className={styles.noCustomerNote} role="status">
                                            No customer linked — this order will not earn loyalty points.
                                        </span>
                                    )}
                                    {newRequestTotal !== null && (
                                        <span className={styles.formTotal} aria-live="polite">Total {formatPeso(newRequestTotal)}</span>
                                    )}
                                    <Button type="submit" size="default" variant="outline" disabled={submitting || pricesLoading || catalogPrices.length === 0}
                                        onClick={() => { startAnotherRef.current = true; }}>
                                        Create &amp; start another
                                    </Button>
                                    <Button type="submit" size="default" variant="primary" disabled={submitting || pricesLoading || catalogPrices.length === 0}
                                        onClick={() => { startAnotherRef.current = false; }}>
                                        {submitting ? 'Creating…' : 'Create Request'}
                                    </Button>
                                </div>
                            </form>
                        </Form>
                    </div>
                </div>
            )}


            <div className={styles.metricsGrid} aria-label="Service request summary">
                {summaryMetrics.map((metric) => {
                    const Icon = metric.icon;
                    return (
                        <div key={metric.label} className={styles.metricItem}>
                            <div className={`${styles.metricIcon} ${styles[`metricIcon${metric.tone[0].toUpperCase()}${metric.tone.slice(1)}`]}`}>
                                <Icon size={20} strokeWidth={2} />
                            </div>
                            <div className={styles.metricCopy}>
                                <span className={styles.metricLabel}>{metric.label}</span>
                                <strong className={styles.metricValue}>{loading ? '—' : metric.value}</strong>
                                <span className={styles.metricHelper}>{metric.helper}</span>
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className={styles.card}>
                <div className={styles.tabsWrapper}>
                    <div className={styles.toolbarTabs}>
                        <Tabs value={activeTab} onValueChange={setActiveTab}>
                            <TabsList className={styles.statusTabs}>
                                <TabsTrigger value="all">Total Orders</TabsTrigger>
                                <TabsTrigger value="pending">Pending</TabsTrigger>
                                <TabsTrigger value="transit">In Transit</TabsTrigger>
                                <TabsTrigger value="completed">Completed</TabsTrigger>
                                <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
                                <TabsTrigger value="under-review">Under Review</TabsTrigger>
                                <TabsTrigger value="late">At risk / Late{lateCount > 0 ? ` (${lateCount})` : ''}</TabsTrigger>
                            </TabsList>
                        </Tabs>
                    </div>
                    <div className={styles.toolbarControls}>
                        <label className={styles.searchField}>
                            <Search size={16} aria-hidden="true" />
                            <Input
                                aria-label="Search service requests"
                                placeholder="Search customer, contact, or request ID..."
                                value={searchQuery}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                            />
                        </label>
                        <label className={styles.dateField}>
                            <CalendarDays size={16} aria-hidden="true" />
                            <Input
                                type="date"
                                aria-label="Filter by requested date"
                                value={requestedDate}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRequestedDate(e.target.value)}
                            />
                        </label>
                        <Button variant="outline" size="sm" onClick={() => void loadRequests()} disabled={loading} aria-label="Refresh service requests">
                            <RefreshCw size={14} /> Refresh
                        </Button>
                    </div>
                </div>
                <div className={styles.tableWrapper}>
                    {assigningId !== null && (
                        <div 
                            style={{ position: 'fixed', inset: 0, zIndex: 40, backgroundColor: 'rgba(0,0,0,0.4)' }} 
                            onClick={closeAssign}
                            aria-hidden="true"
                        />
                    )}
                    <table role="table" className={styles.table}>
                        <colgroup>
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '8%' }} />
                            <col style={{ width: '11%' }} />
                            <col style={{ width: '9%' }} />
                            <col style={{ width: '8%' }} />
                            <col style={{ width: '8%' }} />
                            <col style={{ width: '8%' }} />
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '14%' }} />
                        </colgroup>
                        <thead role="rowgroup">
                            <tr role="row">
                                <th scope="col">Status</th><th scope="col">Source</th><th scope="col">Request ID</th><th scope="col">Customer</th><th scope="col">Contact</th>
                                <th className={styles.cylinderCell}>Cylinders</th>
                                <th className={styles.spacedColumn}>Requested</th>
                                <th className={styles.spacedColumn}>SLA</th>
                                <th>Delivery Rider</th><th>Actions</th>
                            </tr>
                        </thead>
                        <tbody role="rowgroup">
                            {loading ? (
                                <tr><td colSpan={10} className={styles.emptyState}>Loading service requests…</td></tr>
                            ) : error ? (
                                <tr>
                                    <td colSpan={10} className={styles.emptyState}>
                                        <div style={{ marginBottom: '0.75rem' }}>{error}</div>
                                        <Button variant="outline" size="sm" onClick={() => void loadRequests()}>Try again</Button>
                                    </td>
                                </tr>
                            ) : paginatedRequests.length === 0 ? (
                                <tr><td colSpan={10} className={styles.emptyState}>No service requests found for this view.</td></tr>
                            ) : (
                                paginatedRequests.map(req => {
                                    const slaState = getSlaState(req);
                                    const SlaIcon = slaState.label === 'Breached' || slaState.label === 'At risk'
                                        ? AlertTriangle
                                        : slaState.label === 'On time'
                                            ? CheckCircle2
                                            : slaState.label === 'In progress'
                                                ? Truck
                                                : Clock3;

                                    return (
                                    <React.Fragment key={req.id}>
                                    <tr
                                        role="row"
                                        className={styles.clickableRow} 
                                        onClick={() => {
                                            if (expandedRowId === req.id) {
                                                setExpandedRowId(null);
                                            } else {
                                                closeAllPanels();
                                                setExpandedRowId(req.id);
                                            }
                                        }}
                                    >
                                        <td role="cell" data-label="Status">
                                            <div className={styles.statusCellFlex}>
                                                {expandedRowId === req.id ? (
                                                    <ChevronUp size={10} style={{ color: '#64748b', flexShrink: 0, minWidth: '10px', display: 'block' }} />
                                                ) : (
                                                    <ChevronDown size={10} style={{ color: '#64748b', flexShrink: 0, minWidth: '10px', display: 'block' }} />
                                                )}
                                                <Badge
                                                    variant={getStatusVariant(req.status)}
                                                    className={`${styles.statusBadge} ${req.status === 'Dispatched' ? styles.dispatchedStatusBadge : ''} ${req.status === 'Under Review' ? styles.underReviewStatusBadge : ''}`}
                                                >
                                                    {req.status}
                                                </Badge>
                                                {req.delivery_offer_expires_at && <span className={styles.subText}>Awaiting Delivery Rider acceptance</span>}
                                            </div>
                                        </td>
                                        {/* order_source is a mandatory tag on every row (SRD channel-level SLA reporting) */}
                                        <td role="cell" data-label="Source" className={styles.sourceCell}>
                                            {req.order_source === 'Mobile App' ? (
                                                <Badge variant="info" className={styles.sourceBadge}>
                                                    <Smartphone size={16} /> Mobile App
                                                </Badge>
                                            ) : (
                                                <Badge variant="secondary" className={`${styles.sourceBadge} ${styles.walkInSourceBadge}`}>
                                                    <Store size={16} /> Walk-in/Phone
                                                </Badge>
                                            )}
                                        </td>
                                        <td role="cell" data-label="Request ID" className={styles.requestIdCell}>
                                            <span className={styles.monoText}>{req.sr_code}</span>
                                        </td>
                                        <td role="cell" data-label="Customer" className={styles.customerCell}>
                                            <span className={`${styles.primaryText} ${styles.boldText} ${styles.truncate}`} title={req.customer_name}>{req.customer_name}</span>
                                            <span className={`${styles.monoText} ${styles.mutedText}`}>
                                                {req.customer_code ?? 'Legacy record'}
                                            </span>
                                        </td>
                                        <td role="cell" data-label="Contact" className={styles.contactCell}>{req.customer_contact}</td>
                                        <td role="cell" data-label="Cylinders" className={styles.cylinderCell}>
                                            {serviceRequestItems(req).map(item => (
                                                <div key={item.cylinder_size} className={styles.primaryText}>{item.quantity}× {item.cylinder_size}</div>
                                            ))}
                                            {req.total_amount !== null && (
                                                <div className={styles.mutedText} style={{ marginTop: '0.25rem', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
                                                    {formatPeso(Number(req.total_amount))}
                                                </div>
                                            )}
                                        </td>
                                        <td role="cell" data-label="Requested" className={styles.spacedColumn}>
                                            <span className={styles.requestedDate}>
                                                {(() => {
                                                    const d = formatRequestedAt(req.requested_at);
                                                    const idx = d.lastIndexOf(', ');
                                                    if (idx === -1) return <span className={styles.primaryText}>{d}</span>;
                                                    return (
                                                        <>
                                                            <span className={styles.primaryText}>{d.slice(0, idx)}</span>
                                                            <span className={styles.subText}>{d.slice(idx + 2)}</span>
                                                        </>
                                                    );
                                                })()}
                                            </span>
                                        </td>
                                        <td role="cell" data-label="SLA" className={`${styles.slaCell} ${styles.spacedColumn}`}>
                                            <span className={`${styles.slaState} ${styles[slaState.className]}`}>
                                                <SlaIcon size={14} strokeWidth={2} />
                                                {slaState.label}
                                            </span>
                                        </td>
                                        <td role="cell" data-label="Delivery Rider" className={styles.riderCell}>
                                            {req.rider_id ? (
                                                (() => {
                                                    const display = rosterMap[req.rider_id] ?? req.rider_id;
                                                    const match = display.match(/^(.*?) \((.*?)\)$/);
                                                    if (match) {
                                                        return (
                                                            <>
                                                                <span className={styles.primaryText}>{match[1]}</span>
                                                                <span className={styles.subText}>({match[2]})</span>
                                                            </>
                                                        );
                                                    }
                                                    return <span className={styles.primaryText}>{display}</span>;
                                                })()
                                            ) : (
                                                <span className={styles.mutedText}>—</span>
                                            )}
                                        </td>
                                        <td role="cell" className={styles.actionsCell} onClick={e => e.stopPropagation()}>
                                            {req.status === 'Pending' ? (
                                                <div className={`${styles.actionButtons} ${styles.assignButtonRow}`}>
                                                    <Popover open={assigningId === req.id} onOpenChange={(open) => { if (!open) closeAssign(); }}>
                                                        <PopoverTrigger asChild>
                                                            <Button size="sm" variant="primary" disabled={Boolean(req.delivery_offer_expires_at)} onClick={() => openAssign(req.id)}>Assign Delivery Rider</Button>
                                                        </PopoverTrigger>
                                                        <PopoverContent align="end" side="top" sideOffset={8} className={styles.assignPopover}>
                                                            <div className={styles.popoverHeader}>Offer to a Delivery Rider</div>
                                                            <div className={styles.popoverBody}>
                                                                {ridersLoading || availableRiders === null ? (
                                                                    <span className={styles.mutedText}>Loading Delivery Riders…</span>
                                                                ) : availableRiders.length === 0 ? (
                                                                    <span className={styles.mutedText}>No available Delivery Riders</span>
                                                                ) : (
                                                                    <Select
                                                                        value={selectedRiderId}
                                                                        onValueChange={setSelectedRiderId}
                                                                    >
                                                                        <SelectTrigger aria-label="Delivery Rider" style={{ height: '2.25rem', borderRadius: '0.375rem', borderColor: 'rgba(0,0,0,0.15)', color: selectedRiderId ? 'inherit' : '#64748b' }}>
                                                                            <SelectValue placeholder="Select Delivery Rider…">
                                                                                {/* Keep the custom label mounted so Radix never portals item text into it. */}
                                                                                <span>{availableRiders.find(r => r.id === selectedRiderId)?.name}</span>
                                                                            </SelectValue>
                                                                        </SelectTrigger>
                                                                        <SelectContent>
                                                                            {availableRiders.map(r => (
                                                                                <SelectItem key={r.id} value={r.id} style={{ padding: '0.35rem 0.6rem' }}>
                                                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
                                                                                        <span style={{ fontWeight: 500, color: 'var(--foreground)' }}>{r.name}</span>
                                                                                        <span style={{ fontSize: '0.7rem', color: 'var(--muted-foreground)' }}>
                                                                                            {operationalLocationLabel(r)}
                                                                                        </span>
                                                                                    </div>
                                                                                </SelectItem>
                                                                            ))}
                                                                        </SelectContent>
                                                                    </Select>
                                                                )}
                                                            </div>
                                                            <div className={styles.popoverFooter}>
                                                                <Button size="sm" variant="outline" onClick={closeAssign}>Cancel</Button>
                                                                <Button 
                                                                    size="sm" 
                                                                    variant="primary" 
                                                                    disabled={!selectedRiderId || dispatchingId === req.id} 
                                                                    onClick={() => handleDispatch(req.id)}
                                                                    style={{ backgroundColor: '#0074bc', color: 'white', opacity: (!selectedRiderId || dispatchingId === req.id) ? 0.6 : 1 }}
                                                                >
                                                                    {dispatchingId === req.id ? 'Sending…' : 'Send offer'}
                                                                </Button>
                                                            </div>
                                                        </PopoverContent>
                                                    </Popover>
                                                        {isLateOrAtRisk(req) && (
                                                            <Button size="sm" variant="outline" onClick={() => openDelayReason(req.id)}>
                                                                <Clock size={14} /> Log delay
                                                            </Button>
                                                        )}
                                                        <RowActionsMenu items={[
                                                            { label: 'Edit', onClick: () => openEdit(req), icon: <Edit size={16} /> },
                                                            ...(!isLateOrAtRisk(req) ? [{ label: 'Delay Reason', onClick: () => openDelayReason(req.id), icon: <Clock size={16} /> }] : []),
                                                            { label: 'Cancel', onClick: () => openCancel(req.id), danger: true, icon: <X size={16} /> },
                                                        ]} />
                                                    </div>
                                            ) : req.status === 'Dispatched' || req.status === 'En Route' ? (
                                                // Only non-rider Walk-in/Phone orders offer manual completion.
                                                // Existing reassignment, delay, and complaint actions remain available.
                                                <div className={styles.actionButtons}>
                                                    {req.order_source === 'Walk-in/Phone' && req.rider_id === null && <Button
                                                        size="sm"
                                                        variant="primary"
                                                        disabled={deliveringId === req.id}
                                                        onClick={() => setDeliverTarget(req)}
                                                    >
                                                        {deliveringId === req.id ? 'Delivering…' : 'Mark Delivered'}
                                                    </Button>}
                                                    {isLateOrAtRisk(req) && (
                                                        <Button size="sm" variant="outline" onClick={() => openDelayReason(req.id)}>
                                                            <Clock size={14} /> Log delay
                                                        </Button>
                                                    )}
                                                    <RowActionsMenu items={[
                                                        ...(!req.delivery_offer_expires_at ? [{ label: 'Offer reassignment', onClick: () => openReassign(req.id), icon: <RefreshCw size={16} /> }] : []),
                                                        ...(!isLateOrAtRisk(req) ? [{ label: 'Delay Reason', onClick: () => openDelayReason(req.id), icon: <Clock size={16} /> }] : []),
                                                        { label: 'Log Complaint', onClick: () => openLogComplaint(req.id), danger: true, icon: <AlertTriangle size={16} /> },
                                                    ]} />
                                                </div>
                                            ) : req.status === 'Delivered' ? (
                                                // Closed → still eligible for a lost/undelivered cylinder complaint
                                                // (BM-US-04 AC1: "any closed or active" request).
                                                <div className={styles.actionButtons}>
                                                    <DeliveryProofViewer
                                                        serviceRequestId={req.id}
                                                        serviceRequestCode={req.sr_code}
                                                    />
                                                    <Button size="sm" variant="outline" onClick={() => openLogComplaint(req.id)}>
                                                        Log Complaint
                                                    </Button>
                                                </div>
                                            ) : req.status === 'Under Review' ? (
                                                // A complaint has already been logged (BM-021) — no further BM
                                                // action is defined for this journey (no resolve/close AC exists).
                                                <div className={styles.actionButtons}>
                                                    <DeliveryProofViewer
                                                        serviceRequestId={req.id}
                                                        serviceRequestCode={req.sr_code}
                                                    />
                                                    <span className={`${styles.mutedText} ${styles.complaintOpenNote}`}>Complaint open · resolve it in Feedback</span>
                                                </div>
                                            ) : (
                                                <span className={styles.mutedText}>—</span>
                                            )}
                                        </td>
                                    </tr>
                                    {expandedRowId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10} className={styles.expandedPanelCell}>
                                                <div className={styles.expandedPanel}>
                                                    <div className={styles.timelineGrid}>
                                                        <div className={styles.timelineItem}>
                                                            <span className={styles.timelineLabel}>Customer</span>
                                                            <span className={styles.timelineText}>{req.customer_name}</span>
                                                        </div>
                                                        {req.dispatched_at && (
                                                            <div className={styles.timelineItem}>
                                                                <span className={styles.timelineLabel}>Dispatched</span>
                                                                <span className={styles.timelineTime}>{formatRequestedAt(req.dispatched_at)}</span>
                                                            </div>
                                                        )}
                                                        {req.delivered_at && (
                                                            <div className={styles.timelineItem}>
                                                                <span className={styles.timelineLabel}>Delivered</span>
                                                                <span className={styles.timelineTime}>{formatRequestedAt(req.delivered_at)}</span>
                                                            </div>
                                                        )}
                                                        {req.delay_reason && (
                                                            <div className={styles.timelineItem}>
                                                                <span className={styles.timelineLabel}>Delay Note</span>
                                                                <span className={styles.timelineText}>{req.delay_reason}</span>
                                                            </div>
                                                        )}
                                                        {req.sla_breach_segment && (
                                                            <div className={styles.timelineItem}>
                                                                <span className={styles.timelineLabel}>SLA Issue</span>
                                                                <span className={`${styles.timelineText} ${styles.slaDanger}`}>{req.sla_breach_segment.replace(/_/g, ' ')}</span>
                                                            </div>
                                                        )}
                                                        {!req.dispatched_at && !req.delay_reason && !req.sla_breach_segment && (
                                                            <div className={styles.timelineItem}>
                                                                <span className={styles.mutedText}>No additional status details.</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {/* Inline Edit editor (BM-035). Full-width expanded row so the
                                        order-detail fields aren't cramped in the Actions cell. Customer
                                        identity/contact are intentionally NOT editable here. */}
                                    {editingId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10}>
                                                <div className={styles.editorPanel}>
                                                    <span className={styles.editorTitle}>Edit request — {req.customer_name}</span>
                                                    <div className={styles.editorGrid}>
                                                        <div className={styles.editorField}>
                                                            <label className={styles.fieldLabel} htmlFor={`edit-address-${req.id}`}>Delivery Address</label>
                                                            <Input
                                                                id={`edit-address-${req.id}`}
                                                                value={editValues.deliveryAddress}
                                                                onChange={e => setEditValues(p => ({ ...p, deliveryAddress: e.target.value }))}
                                                            />
                                                        </div>
                                                        <div className={styles.editorField}>
                                                            <label className={styles.fieldLabel} htmlFor={`edit-instructions-${req.id}`}>Special Instructions</label>
                                                            <Input
                                                                id={`edit-instructions-${req.id}`}
                                                                placeholder="e.g. Leave at guardhouse"
                                                                value={editValues.specialInstructions}
                                                                onChange={e => setEditValues(p => ({ ...p, specialInstructions: e.target.value }))}
                                                            />
                                                        </div>
                                                    </div>
                                                    <fieldset className={styles.cylinderEditor}>
                                                        <legend className={styles.fieldLabel}>Cylinders</legend>
                                                        {editValues.items.map((item, index) => (
                                                            <div key={index} className={styles.cylinderEditorRow}>
                                                                <div className={styles.editorField}>
                                                                    <label className={styles.fieldLabel} htmlFor={`edit-cylinder-${req.id}-${index}`}>Cylinder Size</label>
                                                                    <Select
                                                                        value={item.cylinder_size}
                                                                        onValueChange={value => updateEditItem(index, { cylinder_size: value })}
                                                                    >
                                                                        <SelectTrigger
                                                                            id={`edit-cylinder-${req.id}-${index}`}
                                                                            className="min-h-[2.65rem] bg-white text-slate-600"
                                                                        >
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent>
                                                                            {!CYLINDER_SIZES.some(size => size === item.cylinder_size) && (
                                                                                <SelectItem value={item.cylinder_size}>{item.cylinder_size}</SelectItem>
                                                                            )}
                                                                            {[...CYLINDER_SIZES].reverse().map(size => (
                                                                                <SelectItem key={size} value={size} disabled={editValues.items.some((other, i) => i !== index && other.cylinder_size === size)}>{size}</SelectItem>
                                                                            ))}
                                                                        </SelectContent>
                                                                    </Select>
                                                                </div>
                                                                <div className={styles.editorField}>
                                                                    <label className={styles.fieldLabel} htmlFor={`edit-quantity-${req.id}-${index}`}>Quantity</label>
                                                                    <Input
                                                                        id={`edit-quantity-${req.id}-${index}`}
                                                                        type="number"
                                                                        min="1"
                                                                        value={item.quantity}
                                                                        onChange={event => updateEditItem(index, { quantity: event.target.value === '' ? '' : Number(event.target.value) })}
                                                                    />
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </fieldset>
                                                    {editError && <p className={styles.fieldError}>{editError}</p>}
                                                    <div className={styles.editorActions}>
                                                        {editTotal(req) !== null && (
                                                            <span className={styles.formTotal} aria-live="polite">New total {formatPeso(editTotal(req) ?? 0)}</span>
                                                        )}
                                                        <Button size="sm" variant="ghost" onClick={closeEdit} disabled={savingEditId === req.id}>Cancel</Button>
                                                        <Button size="sm" variant="primary" onClick={() => handleSaveEdit(req)} disabled={savingEditId === req.id}>
                                                            {savingEditId === req.id ? 'Saving…' : 'Save Changes'}
                                                        </Button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {/* Cancel-with-mandatory-reason panel (BM-036). No browser prompt():
                                        the reason is a required BM Input, blocked client-side when empty. */}
                                    {cancelConfirmId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10}>
                                                <div className={styles.cancelPanel}>
                                                    <span className={styles.editorTitle}>Cancel request — {req.customer_name}</span>
                                                    <label className={styles.fieldLabel} htmlFor={`cancel-reason-${req.id}`}>
                                                        Reason for cancellation <span className={styles.requiredMark} aria-hidden="true">*</span>
                                                    </label>
                                                    <Input
                                                        id={`cancel-reason-${req.id}`}
                                                        placeholder="e.g. Customer no longer needs the delivery"
                                                        value={cancelReason}
                                                        onChange={e => setCancelReason(e.target.value)}
                                                    />
                                                    {cancelError && <p className={styles.fieldError}>{cancelError}</p>}
                                                    <div className={styles.editorActions}>
                                                        <Button size="sm" variant="ghost" onClick={closeCancel} disabled={cancellingId === req.id}>Keep Request</Button>
                                                        <Button size="sm" variant="danger" onClick={() => handleCancelOrder(req.id)} disabled={cancellingId === req.id}>
                                                            {cancellingId === req.id ? 'Cancelling…' : 'Confirm Cancel'}
                                                        </Button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {/* Log Complaint panel (BM-US-04, BM-019/020/021 combined). Available
                                        on Dispatched/En Route/Delivered rows — "any closed or active
                                        Service Request". Submitting sets the request to Under Review. */}
                                    {logComplaintId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10}>
                                                <div className={styles.cancelPanel}>
                                                    <span className={styles.editorTitle}>Log complaint — {req.customer_name}</span>
                                                    <label className={styles.fieldLabel} htmlFor={`complaint-category-${req.id}`}>Issue type</label>
                                                    <Select value={complaintCategory} onValueChange={setComplaintCategory}>
                                                        <SelectTrigger id={`complaint-category-${req.id}`}>
                                                            <SelectValue placeholder="Select issue type…" />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            <SelectItem value="lost_cylinder">Lost / undelivered cylinder</SelectItem>
                                                            <SelectItem value="late_delivery">Late delivery</SelectItem>
                                                            <SelectItem value="wrong_item">Wrong item</SelectItem>
                                                            <SelectItem value="safety">Safety concern</SelectItem>
                                                            <SelectItem value="billing">Billing issue</SelectItem>
                                                            <SelectItem value="other">Other</SelectItem>
                                                        </SelectContent>
                                                    </Select>
                                                    <label className={styles.fieldLabel} htmlFor={`complaint-desc-${req.id}`}>
                                                        Description <span className={styles.requiredMark} aria-hidden="true">*</span>
                                                    </label>
                                                    <Input
                                                        id={`complaint-desc-${req.id}`}
                                                        placeholder="e.g. Customer reports the cylinder never arrived; Delivery Rider marked it delivered."
                                                        value={complaintDescription}
                                                        onChange={e => setComplaintDescription(e.target.value)}
                                                    />
                                                    {complaintError && <p className={styles.fieldError}>{complaintError}</p>}
                                                    <div className={styles.editorActions}>
                                                        <Button size="sm" variant="ghost" onClick={closeLogComplaint} disabled={loggingComplaintId === req.id}>
                                                            Cancel
                                                        </Button>
                                                        <Button size="sm" variant="primary" onClick={() => handleLogComplaint(req.id)} disabled={loggingComplaintId === req.id}>
                                                            {loggingComplaintId === req.id ? 'Logging…' : 'Log Complaint'}
                                                        </Button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {/* Reassign panel (BM-US-02, story BM-010): pick a new Available rider.
                                        Reuses the same availableRiders/selectedRiderId the assign panel above
                                        uses — same underlying concept, only ever one open at a time. */}
                                    {reassignId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10}>
                                                <div className={styles.cancelPanel}>
                                                    <span className={styles.editorTitle}>
                                                        Reassign — {req.customer_name} (currently {req.rider_id ? (rosterMap[req.rider_id] ?? req.rider_id) : '—'})
                                                    </span>
                                                    <label className={styles.fieldLabel} htmlFor={`reassign-rider-${req.id}`}>New Delivery Rider</label>
                                                    {ridersLoading || availableRiders === null ? (
                                                        <span className={styles.mutedText}>Loading Delivery Riders…</span>
                                                    ) : availableRiders.length === 0 ? (
                                                        <span className={styles.mutedText}>No other available Delivery Riders</span>
                                                    ) : (
                                                        <Select value={selectedRiderId} onValueChange={setSelectedRiderId}>
                                                            <SelectTrigger
                                                                id={`reassign-rider-${req.id}`}
                                                                aria-label="Select new Delivery Rider"
                                                                className="min-h-[2.65rem] bg-white text-slate-600"
                                                            >
                                                                <SelectValue placeholder="Select Delivery Rider…" />
                                                            </SelectTrigger>
                                                            <SelectContent>
                                                                {availableRiders.map(r => (
                                                                    <SelectItem key={r.id} value={r.id}>
                                                                        {r.name} · {operationalLocationLabel(r)}
                                                                    </SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                    )}
                                                    {reassignError && <p className={styles.fieldError}>{reassignError}</p>}
                                                    <div className={styles.editorActions}>
                                                        <Button size="sm" variant="ghost" onClick={closeReassign} disabled={reassigningId === req.id}>
                                                            Cancel
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="primary"
                                                            disabled={!selectedRiderId || reassigningId === req.id}
                                                            onClick={() => handleReassign(req.id)}
                                                        >
                                                            {reassigningId === req.id ? 'Sending…' : 'Send reassignment offer'}
                                                        </Button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {/* Delay reason panel (BM-US-02, story BM-011): dropdown + optional note. */}
                                    {delayReasonId === req.id && (
                                        <tr className={styles.editorRow}>
                                            <td colSpan={10}>
                                                <div className={styles.cancelPanel}>
                                                    <span className={styles.editorTitle}>Log delay reason — {req.customer_name}</span>
                                                    <label className={styles.fieldLabel} htmlFor={`delay-category-${req.id}`}>Reason</label>
                                                    <Select value={delayReasonCategory} onValueChange={setDelayReasonCategory}>
                                                        <SelectTrigger id={`delay-category-${req.id}`}>
                                                            <SelectValue placeholder="Select a reason…" />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            <SelectItem value="traffic">Traffic</SelectItem>
                                                            <SelectItem value="weather">Weather</SelectItem>
                                                            <SelectItem value="customer_unavailable">Customer unavailable</SelectItem>
                                                            <SelectItem value="vehicle_issue">Vehicle issue</SelectItem>
                                                            <SelectItem value="address_issue">Address issue</SelectItem>
                                                            <SelectItem value="other">Other</SelectItem>
                                                        </SelectContent>
                                                    </Select>
                                                    <label className={styles.fieldLabel} htmlFor={`delay-note-${req.id}`}>Note (optional)</label>
                                                    <Input
                                                        id={`delay-note-${req.id}`}
                                                        placeholder="e.g. Flooding on the main road"
                                                        value={delayReasonNote}
                                                        onChange={e => setDelayReasonNote(e.target.value)}
                                                    />
                                                    <div className={styles.editorActions}>
                                                        <Button size="sm" variant="ghost" onClick={closeDelayReason} disabled={loggingDelayReasonId === req.id}>
                                                            Cancel
                                                        </Button>
                                                        <Button size="sm" variant="primary" onClick={() => handleLogDelayReason(req.id)} disabled={loggingDelayReasonId === req.id}>
                                                            {loggingDelayReasonId === req.id ? 'Logging…' : 'Log Reason'}
                                                        </Button>
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    </React.Fragment>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
                {filteredRequests.length > 0 && (
                    <div className={styles.paginationRow}>
                        <div className={styles.resultCountTotal}>
                            Showing {(currentPage - 1) * ITEMS_PER_PAGE + 1}–{Math.min(currentPage * ITEMS_PER_PAGE, filteredRequests.length)} of {filteredRequests.length} orders
                        </div>
                        <Pagination
                            size="large"
                            currentPage={currentPage}
                            totalPages={totalPages}
                            onPageChange={setCurrentPage}
                        />
                    </div>
                )}
            </div>

            <DeliveryRiderLocations
                riders={rosterData?.riders ?? []}
                loading={rosterLoading}
                refreshing={rosterRefreshing}
                error={rosterError?.message ?? null}
                onRefresh={() => { void loadRoster(); }}
            />
            {/* ── New Customer Modal ── portal so it escapes overflow:hidden on .card */}
            {mounted && showNewCustomerModal && portalContainer && ReactDOM.createPortal(
                <div
                    style={{
                        position: 'fixed', inset: 0, zIndex: 9999,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        backgroundColor: 'rgba(0,0,0,0.45)',
                    }}
                    onMouseDown={(e) => { if (e.target === e.currentTarget) setShowNewCustomerModal(false); }}
                >
                    <div style={{
                        background: 'var(--card)', borderRadius: '0.5rem',
                        border: '1px solid var(--border)',
                        boxShadow: '0 8px 30px rgba(0,0,0,0.15)',
                        padding: '1.25rem', width: '100%', maxWidth: '420px', margin: '1rem',
                        display: 'flex', flexDirection: 'column', gap: '0',
                    }}>
                        <div className={styles.popoverHeader} style={{ marginBottom: '0.75rem' }}>Register New Customer</div>
                        <div className={styles.popoverBody} style={{ gap: '0.75rem' }}>
                            <div>
                                <label className={styles.fieldLabel} htmlFor="modal-customer-name">Full Name</label>
                                <Input id="modal-customer-name" placeholder="Juan Dela Cruz"
                                    value={newCustomer.name}
                                    onChange={e => setNewCustomer(p => ({ ...p, name: e.target.value }))}
                                    onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
                                {newCustomerErrors.name && <p className={styles.fieldError} style={{ marginTop: '0.2rem' }}>{newCustomerErrors.name}</p>}
                            </div>
                            <div>
                                <label className={styles.fieldLabel} htmlFor="modal-customer-contact">Contact Number</label>
                                <Input id="modal-customer-contact" placeholder="+63 9XX XXX XXXX"
                                    value={newCustomer.contactNumber}
                                    onChange={e => setNewCustomer(p => ({ ...p, contactNumber: formatPHMobile(e.target.value) }))}
                                    onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
                                {newCustomerErrors.contactNumber && <p className={styles.fieldError} style={{ marginTop: '0.2rem' }}>{newCustomerErrors.contactNumber}</p>}
                            </div>
                            <div>
                                <label className={styles.fieldLabel} htmlFor="modal-customer-address">Delivery Address</label>
                                <Input id="modal-customer-address" placeholder="123 Mabini St, Makati"
                                    value={newCustomer.deliveryAddress}
                                    onChange={e => setNewCustomer(p => ({ ...p, deliveryAddress: e.target.value }))}
                                    onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
                                {newCustomerErrors.deliveryAddress && <p className={styles.fieldError} style={{ marginTop: '0.2rem' }}>{newCustomerErrors.deliveryAddress}</p>}
                            </div>
                            <div>
                                <label className={styles.fieldLabel} htmlFor="modal-customer-account-type">Loyalty Program</label>
                                <Select 
                                    value={newCustomer.accountType === 'household' ? 'Household Points' : newCustomer.accountType === 'commercial' ? 'Commercial 30+1' : ''} 
                                    onValueChange={(val: string) => {
                                        if (val === 'Household Points') setNewCustomer(p => ({ ...p, accountType: 'household' }));
                                        else if (val === 'Commercial 30+1') setNewCustomer(p => ({ ...p, accountType: 'commercial' }));
                                    }}
                                >
                                    <SelectTrigger id="modal-customer-account-type" style={{ height: '2.25rem', borderRadius: '0.375rem', borderColor: 'rgba(0,0,0,0.15)' }}>
                                        <SelectValue placeholder="Select loyalty program..." />
                                    </SelectTrigger>
                                    <SelectContent style={{ zIndex: 10000 }}>
                                        <SelectItem value="Household Points">Household Points</SelectItem>
                                        <SelectItem value="Commercial 30+1">Commercial 30+1</SelectItem>
                                    </SelectContent>
                                </Select>
                                {newCustomerErrors.accountType && <p className={styles.fieldError} style={{ marginTop: '0.2rem' }}>{newCustomerErrors.accountType}</p>}
                            </div>
                        </div>
                        <div className={styles.popoverFooter}>
                            <Button size="sm" variant="outline" onClick={() => setShowNewCustomerModal(false)} disabled={creatingCustomer}>
                                Cancel
                            </Button>
                            <Button
                                size="sm" variant="primary"
                                style={{ backgroundColor: '#0074bc', color: 'white', opacity: creatingCustomer ? 0.6 : 1 }}
                                onClick={handleCreateCustomer}
                                disabled={creatingCustomer}
                            >
                                {creatingCustomer ? 'Registering…' : 'Register'}
                            </Button>
                        </div>
                    </div>
                </div>,
                portalContainer
            )}
            {deliverTarget && (
                <ConfirmActionDialog
                    key={deliverTarget.id}
                    open
                    onOpenChange={(open) => { if (!open) setDeliverTarget(null); }}
                    title="Mark this order delivered?"
                    description={<>
                        <span className="block font-medium text-gray-900">{deliverTarget.sr_code} · {deliverTarget.customer_name}</span>
                        <span className="mt-1 block">
                            {serviceRequestItems(deliverTarget).map(item => `${item.quantity}× ${item.cylinder_size}`).join(', ')}
                            {deliverTarget.total_amount !== null ? ` · ${formatPeso(Number(deliverTarget.total_amount))}` : ''}
                        </span>
                        <span className="mt-2 block">This completes the order and records it as delivered now. It can&apos;t be undone.</span>
                    </>}
                    confirmLabel="Mark Delivered"
                    busyLabel="Delivering…"
                    icon={<CheckCircle2 className="h-5 w-5" />}
                    busy={deliveringId === deliverTarget.id}
                    onConfirm={async () => { await handleDeliver(deliverTarget.id); setDeliverTarget(null); }}
                />
            )}
        </>
    );
}
