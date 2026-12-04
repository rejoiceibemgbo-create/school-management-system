
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const APPROVAL_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
];

const ALLOWED_ROLES = [
  ...APPROVAL_ROLES,
  'class_teacher',
];

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = await verifySessionToken(token);

  if (!session?.userId || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, full_name, role, status, assigned_class_id, school_id')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .eq('status', 'active')
    .maybeSingle();

  if (error || !user) return null;

  return user;
}

async function getTeacherClassIds(user: {
  id: string;
  assigned_class_id?: string | null;
}) {
  const { data: assignments, error } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', user.id);

  if (error) throw error;

  const assignedIds = (assignments || [])
    .map((item) => item.class_id)
    .filter(
      (id): id is string =>
        typeof id === 'string' && id.length > 0
    );

  if (assignedIds.length > 0) {
    return [...new Set(assignedIds)];
  }

  // Support older records with one assigned class.
  if (user.assigned_class_id) {
    const { error: insertError } = await supabase
      .from('teacher_class_assignments')
      .upsert(
        {
          school_id: SCHOOL_ID,
          teacher_id: user.id,
          class_id: user.assigned_class_id,
        },
        { onConflict: 'school_id,teacher_id,class_id' }
      );

    if (insertError) throw insertError;

    return [user.assigned_class_id];
  }

  return [];
}

async function canAccessClass(
  user: {
    id: string;
    role: string;
    assigned_class_id?: string | null;
  },
  classId: string
) {
  if (APPROVAL_ROLES.includes(user.role)) {
    return true;
  }

  if (user.role !== 'class_teacher') {
    return false;
  }

  const assignedClassIds = await getTeacherClassIds(user);

  return assignedClassIds.includes(classId);
}

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    // Only administrators and the Head Teacher can view approvals.
    if (!APPROVAL_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to view result approvals.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');

    let query = supabase
      .from('result_approvals')
      .select('*')
      .eq('school_id', SCHOOL_ID)
      .order('submitted_at', { ascending: false });

    if (sessionId) query = query.eq('session_id', sessionId);
    if (termId) query = query.eq('term_id', termId);

    const { data: approvals, error } = await query;

    if (error) throw error;

    const [classesRes, subjectsRes, usersRes] = await Promise.all([
      supabase
        .from('classes')
        .select('id, name')
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('subjects')
        .select('id, name')
        .eq('school_id', SCHOOL_ID),

      supabase
        .from('users')
        .select('id, full_name')
        .eq('school_id', SCHOOL_ID),
    ]);

    if (classesRes.error) throw classesRes.error;
    if (subjectsRes.error) throw subjectsRes.error;
    if (usersRes.error) throw usersRes.error;

    const detailedApprovals = (approvals || []).map((app) => {
      const cls = (classesRes.data || []).find(
        (item) => item.id === app.class_id
      );

      const sub = (subjectsRes.data || []).find(
        (item) => item.id === app.subject_id
      );

      const submitter = (usersRes.data || []).find(
        (item) => item.id === app.submitted_by
      );

      const reviewer = (usersRes.data || []).find(
        (item) => item.id === app.reviewed_by
      );

      return {
        id: app.id,
        schoolId: app.school_id,
        sessionId: app.session_id,
        termId: app.term_id,
        classId: app.class_id,
        subjectId: app.subject_id,
        status: app.status,
        submittedBy: app.submitted_by,
        submittedAt: app.submitted_at,
        reviewedBy: app.reviewed_by,
        reviewedAt: app.reviewed_at,
        rejectionReason: app.rejection_reason,
        className: cls?.name || 'Unknown Class',
        subjectName: sub?.name || 'All Subjects',
        submitterName: submitter?.full_name || 'Teacher',
        reviewerName: reviewer?.full_name,
      };
    });

    return NextResponse.json({
      approvals: detailedApprovals,
    });
  } catch (error) {
    console.error('Fetch approvals error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch approvals' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!ALLOWED_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to perform this action.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const {
      action,
      approvalId,
      sessionId,
      termId,
      classId,
      subjectId,
      rejectionReason,
    } = body;

    const now = new Date().toISOString();

    // Submit results for approval.
    if (action === 'submit') {
      if (!sessionId || !termId || !classId) {
        return NextResponse.json(
          { error: 'Session, term, and class are required.' },
          { status: 400 }
        );
      }

      const hasAccess = await canAccessClass(user, classId);

      if (!hasAccess) {
        return NextResponse.json(
          { error: 'You are not assigned to this class.' },
          { status: 403 }
        );
      }

      const { data: classRecord, error: classError } = await supabase
        .from('classes')
        .select('id')
        .eq('id', classId)
        .eq('school_id', SCHOOL_ID)
        .maybeSingle();

      if (classError) throw classError;

      if (!classRecord) {
        return NextResponse.json(
          { error: 'Class not found.' },
          { status: 404 }
        );
      }

      const newApproval = {
        id: `app_${Date.now()}_${Math.random()
          .toString(36)
          .substring(2, 6)}`,
        school_id: SCHOOL_ID,
        session_id: sessionId,
        term_id: termId,
        class_id: classId,
        subject_id: subjectId || null,
        status: 'pending',
        submitted_by: user.id,
        submitted_at: now,
      };

      const { data, error } = await supabase
        .from('result_approvals')
        .insert(newApproval)
        .select()
        .single();

      if (error) throw error;

      const { error: auditError } = await supabase
        .from('audit_logs')
        .insert({
          school_id: SCHOOL_ID,
          user_id: user.id,
          user_name: user.full_name || 'Teacher',
          action: 'SUBMIT_FOR_APPROVAL',
          entity_type: 'approval',
          entity_id: newApproval.id,
          details: 'Submitted results for approval',
        });

      if (auditError) throw auditError;

      return NextResponse.json({
        success: true,
        approval: data,
      });
    }

    // Only administrators and the Head Teacher can approve or reject.
    if (action === 'approve' || action === 'reject') {
      if (!APPROVAL_ROLES.includes(user.role)) {
        return NextResponse.json(
          { error: 'Only the School Admin or Head Teacher can approve or reject results.' },
          { status: 403 }
        );
      }

      if (!approvalId) {
        return NextResponse.json(
          { error: 'Approval ID is required.' },
          { status: 400 }
        );
      }

      const { data: existingApproval, error: fetchError } = await supabase
        .from('result_approvals')
        .select('*')
        .eq('id', approvalId)
        .eq('school_id', SCHOOL_ID)
        .maybeSingle();

      if (fetchError) throw fetchError;

      if (!existingApproval) {
        return NextResponse.json(
          { error: 'Approval record not found.' },
          { status: 404 }
        );
      }

      if (existingApproval.status !== 'pending') {
        return NextResponse.json(
          { error: 'This result approval has already been processed.' },
          { status: 400 }
        );
      }

      const isApproved = action === 'approve';
      const newStatus = isApproved ? 'approved' : 'rejected';

      const { data: updatedApproval, error: approvalError } = await supabase
        .from('result_approvals')
        .update({
          status: newStatus,
          reviewed_by: user.id,
          reviewed_at: now,
          ...(isApproved
            ? {}
            : {
                rejection_reason:
                  rejectionReason || 'Needs correction',
              }),
        })
        .eq('id', approvalId)
        .eq('school_id', SCHOOL_ID)
        .eq('status', 'pending')
        .select()
        .maybeSingle();

      if (approvalError) throw approvalError;

      if (!updatedApproval) {
        return NextResponse.json(
          { error: 'This approval was already processed. Refresh and try again.' },
          { status: 409 }
        );
      }

      // Update only the scores belonging to this approval record.
      let scoresQuery = supabase
        .from('scores')
        .update({
          status: isApproved ? 'approved' : 'draft',
        })
        .eq('school_id', SCHOOL_ID)
        .eq('session_id', existingApproval.session_id)
        .eq('term_id', existingApproval.term_id)
        .eq('class_id', existingApproval.class_id);

      if (existingApproval.subject_id) {
        scoresQuery = scoresQuery.eq(
          'subject_id',
          existingApproval.subject_id
        );
      }

      const { error: scoresError } = await scoresQuery;

      if (scoresError) throw scoresError;

      const auditAction = isApproved
        ? 'APPROVE_RESULTS'
        : 'REJECT_RESULTS';

      const auditDetails = isApproved
        ? 'Approved results'
        : `Rejected results: ${
            rejectionReason || 'Needs correction'
          }`;

      const { error: auditError } = await supabase
        .from('audit_logs')
        .insert({
          school_id: SCHOOL_ID,
          user_id: user.id,
          user_name: user.full_name || 'Head Teacher / Admin',
          action: auditAction,
          entity_type: 'approval',
          entity_id: approvalId,
          details: auditDetails,
        });

      if (auditError) throw auditError;

      return NextResponse.json({
        success: true,
        approval: updatedApproval,
        message: isApproved
          ? 'Results approved successfully'
          : 'Results rejected for correction',
      });
    }

    return NextResponse.json(
      { error: 'Invalid action' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Process approval error:', error);

    return NextResponse.json(
      { error: 'Failed to process approval action' },
      { status: 500 }
    );
  }
}
