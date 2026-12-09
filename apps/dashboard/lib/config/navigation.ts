import {
  LayoutDashboard,
  Box,
  Users,
  Banknote,
  Clock,
  Gift,
  Megaphone,
  Target,
  Scale,
  Files,
  BarChart4,
  UserCog,
  ShieldCheck,
  Building2,
  FileKey,
  Webhook,
  HelpCircle,
  Truck,
} from 'lucide-react';

export interface SubMenu {
  title: string;
  slug: string;
  route: string;
  permissionKey: string;
}

export interface NavItem {
  id: string;
  label: string;
  slug: string;
  icon: any; // using any for Lucide icon component type simplicity
  group: 'main' | 'administration' | 'support';
  route?: string;
  subItems?: SubMenu[];
  permissionKey: string;
  badgeCount?: number;
}

export const navigationConfig: NavItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    slug: 'dashboard',
    icon: LayoutDashboard,
    group: 'main',
    route: '/',
    permissionKey: 'view_dashboard'
  },
  {
    id: 'corporate-office',
    label: 'Corporate Office',
    slug: 'corporate-office',
    icon: Building2,
    group: 'main',
    route: '/corporate-office',
    permissionKey: 'view_corporate_office',
    subItems: [
      { title: 'Overview', slug: 'overview', route: '/corporate-office', permissionKey: 'view_corporate_office' },
      { title: 'Front Desk', slug: 'front-desk', route: '/corporate-office/front-desk', permissionKey: 'view_corporate_office' },
    ],
  },
  {
    id: 'hris',
    label: 'Human Resources',
    slug: 'human-resources',
    icon: Users,
    group: 'main',
    route: '/hris',
    permissionKey: 'view_hris',
    subItems: [
      // Payroll, Recruitment, and Offboarding live inside the HRIS portal — not as MAIN sidebar modules.
      { title: 'HR Management', slug: 'hr-management', route: '/hris', permissionKey: 'view_hris' },
      { title: 'Crew Mobilization', slug: 'crew-mobilization', route: '/hris/workforce-management/crew-mobilization', permissionKey: 'page.hris.time-and-logs.crew-mobilization.view' },
      { title: 'Workforce Portal', slug: 'workforce-portal', route: '/workforce-portal', permissionKey: 'view_workforce_portal' },
    ]
  },
  {
    id: 'timesheet-management',
    label: 'Timesheet Management',
    slug: 'timesheet-management',
    icon: Clock,
    group: 'main',
    route: '/timesheet-management',
    permissionKey: 'view_timesheet_management',
  },
  {
    id: 'finance',
    label: 'Finance Intelligence & Approvals',
    slug: 'finance',
    icon: Banknote,
    group: 'main',
    route: '/finance',
    permissionKey: 'view_finance_intelligence',
    subItems: [
      { title: 'CFO Dashboard', slug: 'command-centre', route: '/finance/overview/command-centre', permissionKey: 'finance.view' },
      { title: 'Financial Reporting', slug: 'reporting', route: '/finance/reporting', permissionKey: 'finance.view' },
      { title: 'AI Finance Copilot', slug: 'ai-copilot', route: '/finance/ai-copilot', permissionKey: 'finance.view' },
      { title: 'Payment Management', slug: 'approvals', route: '/finance/approvals', permissionKey: 'finance.payments.self' },
      { title: 'Finance Configuration', slug: 'configuration', route: '/finance/configuration', permissionKey: 'finance.configure' },
    ],
  },
  {
    id: 'procurement',
    label: 'Procurement',
    slug: 'procurement',
    icon: Webhook,
    group: 'main',
    route: '/procurement',
    permissionKey: 'view_procurement'
  },
  {
    id: 'eam-cmms',
    label: 'EAM / CMMS',
    slug: 'eam-cmms',
    icon: FileKey,
    group: 'main',
    route: '/eam-cmms',
    permissionKey: 'view_eam_cmms'
  },
  {
    id: 'projects-engineering',
    label: 'Projects & Engineering',
    slug: 'projects-engineering',
    icon: Target,
    group: 'main',
    route: '/projects-engineering',
    permissionKey: 'view_projects_engineering'
  },
  {
    id: 'quality-management',
    label: 'Quality Management',
    slug: 'quality-management',
    icon: Scale,
    group: 'main',
    route: '/quality-management',
    permissionKey: 'view_quality_management'
  },
  {
    id: 'hse-management',
    label: 'HSE Management',
    slug: 'hse-management',
    icon: ShieldCheck,
    group: 'main',
    route: '/hse-management',
    permissionKey: 'view_hse_management'
  },
  {
    id: 'sales-crm',
    label: 'Commercial',
    slug: 'commercial',
    icon: Megaphone,
    group: 'main',
    route: '/commercial/tenders',
    permissionKey: 'view_sales_crm',
    subItems: [
      { title: 'Tenders Management', slug: 'tenders-management', route: '/commercial/tenders', permissionKey: 'view_sales_crm' },
      { title: 'Commercial Opportunities', slug: 'commercial-opportunities', route: '/commercial/tenders/opportunities', permissionKey: 'view_sales_crm' },
      { title: 'Approvals', slug: 'tender-approvals', route: '/commercial/tenders/approvals', permissionKey: 'view_sales_crm' },
      { title: 'Reports & Intelligence', slug: 'tender-reports', route: '/commercial/tenders/reports', permissionKey: 'view_sales_crm' },
    ],
  },
  {
    id: 'inventory-management',
    label: 'Inventory Management',
    slug: 'inventory-management',
    icon: Gift,
    group: 'main',
    route: '/inventory-management',
    permissionKey: 'view_inventory_management'
  },
  {
    id: 'logistics-fleet',
    label: 'Logistics & Fleet',
    slug: 'logistics-fleet',
    icon: Truck,
    group: 'main',
    route: '/logistics-fleet',
    permissionKey: '',
  },
  {
    id: 'operations-center',
    label: 'Operations Center',
    slug: 'operations-center',
    icon: Box,
    group: 'main',
    route: '/operations-center',
    permissionKey: 'operations.view',
    subItems: [
      { title: 'Operations Dashboard', slug: 'operations-dashboard', route: '/operations-center', permissionKey: 'operations.dashboard.view' },
      { title: 'Timesheets', slug: 'timesheets', route: '/operations-center/timesheets', permissionKey: 'operations.timesheets.submit' },
      { title: 'Crew Mobilization', slug: 'crew-mobilization', route: '/hris/workforce-management/crew-mobilization', permissionKey: 'page.hris.time-and-logs.crew-mobilization.view' },
      { title: 'Workforce Allocation', slug: 'workforce-allocation', route: '/operations-center/workforce-allocation', permissionKey: 'operations.allocation.view' },
      { title: 'Resource Planning', slug: 'resource-planning', route: '/operations-center/resource-planning', permissionKey: 'operations.resource-planning.view' },
      { title: 'Daily Activity Reports', slug: 'daily-activity-reports', route: '/operations-center/daily-activity-reports', permissionKey: 'operations.daily-reports.create' },
      { title: 'Production Tracking', slug: 'production-tracking', route: '/operations-center/production-tracking', permissionKey: 'operations.production.view' },
      { title: 'Galvanizing Operations', slug: 'galvanizing', route: '/operations-center/galvanizing', permissionKey: 'operations.galvanizing.view' },
    ]
  },
  {
    id: 'document-management',
    label: 'Document Management',
    slug: 'document-management',
    icon: Files,
    group: 'main',
    route: '/document-management',
    permissionKey: 'view_document_management'
  },
  {
    id: 'reports-analytics',
    label: 'Reports & Analytics',
    slug: 'reports-analytics',
    icon: BarChart4,
    group: 'main',
    route: '/reports-analytics',
    permissionKey: 'view_reports_analytics'
  },

  {
    id: 'it-support',
    label: 'IT & Support',
    slug: 'it-support',
    icon: HelpCircle,
    group: 'main',
    route: '/it-support',
    permissionKey: 'view_it_support',
  },
  {
    id: 'security',
    label: 'Security',
    slug: 'security',
    icon: ShieldCheck,
    group: 'main',
    route: '/security',
    permissionKey: 'view_security',
  },
  {
    id: 'administration',
    label: 'Administration',
    slug: 'administration',
    icon: UserCog,
    group: 'administration',
    route: '/administration',
    permissionKey: 'view_administration',
    subItems: [
      { title: 'User Management', slug: 'user-management', route: '/administration/user-management', permissionKey: 'admin.users.view' },
      { title: 'Roles & Permissions', slug: 'roles-and-permissions', route: '/administration/access-control', permissionKey: 'admin.roles.view' },
      { title: 'Approval Workflow', slug: 'approval-workflow', route: '/administration/approval-workflow', permissionKey: 'workflow.configure' },
      { title: 'System Settings', slug: 'system-settings', route: '/administration/system-settings', permissionKey: 'security.configure' },
      { title: 'Backup & Disaster Recovery', slug: 'backup-disaster-recovery', route: '/administration/backup-disaster-recovery', permissionKey: 'backup.configure' },
      { title: 'User Sessions', slug: 'user-sessions', route: '/administration/user-sessions', permissionKey: 'page.admin.user-sessions.view' },
      { title: 'Audit Trail', slug: 'audit-trail', route: '/administration/audit-trail', permissionKey: 'audit.view' },
      { title: 'Integrations', slug: 'integrations', route: '/administration/integrations', permissionKey: 'integration.view' },
      { title: 'AI & Automation', slug: 'ai-and-automation', route: '/administration/ai-and-automation', permissionKey: 'it.view' },
      { title: 'Compliance & Governance', slug: 'compliance-and-governance', route: '/administration/compliance-and-governance', permissionKey: 'audit.view' },
    ]
  },
];
