
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';
import bcrypt from 'bcryptjs';

const SCHOOL_ID = 'sch_happy_home';

const ALLOWED_ROLES = [
  'school_admin',
  'head_teacher',
  'class_teacher',
  'subject_teacher',
];

const ALLOWED_STATUSES = [
  'active',
  'inactive',
  'pending',
  'rejected',
];

const TEACHER_ROLES = [
  'head_teacher',
  'class_teacher',
  'subject_teacher',
];

async function getRequester(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;
  if (!token) return null;

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) return null;

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, status, role, full_name')
    .eq('id', session.userId)
    .eq('school_id', SCHOOL_ID)
    .maybeSingle();

  if (error || !user || user.status !== 'active') return null;

  return { session, user };
}

async function recordStaffAudit({
  requester,
  targetUser,
  action,
}: {
  requester: any;
  targetUser: any;
  action: 'STAFF_DEACTIVATED' | 'STAFF_REACTIVATED';
}) {
  const { error } = await supabase
    .from('staff_audit_logs')
    .insert([{
      school_id: SCHOOL_ID,
      actor_user_id: requester.user.id,
      target_user_id: targetUser.id,
      actor_name: requester.user.full_name,
      target_name: targetUser.full_name,
      action,
    }]);

  if (error) {
    console.error('Staff audit log error:', error);
    return false;
  }

  return true;
}

function normalizeClassIds(value: any): string[] {
  const values = Array.isArray(value)
    ? value
    : value
      ? [value]
      : [];

  return [...new Set(
    values
      .map((id: any) => String(id || '').trim())
      .filter(Boolean)
  )];
}

async function getClassAssignments(teacherId: string) {
  const { data, error } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', teacherId);

  if (error) {
    console.error('Load teacher class assignments error:', error);
    throw new Error('Unable to load teacher class assignments.');
  }

  return normalizeClassIds((data || []).map((row) => row.class_id));
}

async function saveClassAssignments(
  teacherId: string,
  classIds: string[]
) {
  const cleanIds = normalizeClassIds(classIds);

  if (cleanIds.length > 0) {
    const { data: classes, error: classError } = await supabase
      .from('classes')
      .select('id')
      .eq('school_id', SCHOOL_ID)
      .in('id', cleanIds);

    if (classError) {
      console.error('Validate assigned classes error:', classError);
      throw new Error('Unable to validate selected classes.');
    }

    if ((classes || []).length !== cleanIds.length) {
      throw new Error('One or more selected classes are invalid.');
    }
  }

  const { error: deleteError } = await supabase
    .from('teacher_class_assignments')
    .delete()
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', teacherId);

  if (deleteError) {
    console.error('Clear teacher assignments error:', deleteError);
    throw new Error('Unable to update teacher class assignments.');
  }

  if (cleanIds.length > 0) {
    const rows = cleanIds.map((classId) => ({
      school_id: SCHOOL_ID,
      teacher_id: teacherId,
      class_id: classId,
    }));

    const { error: insertError } = await supabase
      .from('teacher_class_assignments')
      .insert(rows);

    if (insertError) {
      console.error('Save teacher assignments error:', insertError);
      throw new Error('Unable to save teacher class assignments.');
    }
  }
}

async function ensureLegacyAssignment(user: any) {
  const existing = await getClassAssignments(user.id);

  if (existing.length > 0 || !user.assigned_class_id) {
    return existing;
  }

  await saveClassAssignments(user.id, [user.assigned_class_id]);

  return [user.assigned_class_id];
}

// GET: Load staff accounts.
export async function GET(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester) {
      return NextResponse.json(
        { error: 'Unauthorized or inactive account' },
        { status: 401 }
      );
    }

    const isAdmin = requester.user.role === 'school_admin';

    const { data: users, error } = await supabase
      .from('users')
      .select(
        'id, full_name, email, role, phone, assigned_class_id, status, created_at'
      )
      .eq('school_id', SCHOOL_ID)
      .order('full_name', { ascending: true });

    if (error) {
      console.error('Load school users error:', error);
      return NextResponse.json(
        { error: 'Unable to load school users' },
        { status: 500 }
      );
    }

    const safeUsers = await Promise.all(
      (users || []).map(async (user) => {
        const assignedClassIds = await ensureLegacyAssignment(user);

        return {
          id: user.id,
          fullName: user.full_name,
          email: isAdmin ? user.email : '',
          role: user.role,
          phone: isAdmin ? user.phone || '' : '',
          assignedClassId: assignedClassIds[0] || '',
          assignedClassIds,
          status: user.status,
          createdAt: user.created_at,
        };
      })
    );

    return NextResponse.json({ users: safeUsers });
  } catch (error) {
    console.error('Users API error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load school users' },
      { status: 500 }
    );
  }
}

// POST: Administrator creates a staff account.
export async function POST(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester || requester.user.role !== 'school_admin') {
      return NextResponse.json(
        { error: 'Only the school administrator can create staff accounts.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const cleanEmail = String(body.email || '').trim().toLowerCase();
    const cleanName = String(body.fullName || '').trim();
    const cleanPassword = String(body.password || '');
    const cleanRole = String(body.role || 'class_teacher').trim();
    const classIds = normalizeClassIds(
      body.assignedClassIds ?? body.assignedClassId
    );

    if (!cleanEmail || !cleanName || !cleanPassword) {
      return NextResponse.json(
        { error: 'Full name, email and password are required.' },
        { status: 400 }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json(
        { error: 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    if (cleanPassword.length < 8) {
      return NextResponse.json(
        { error: 'Password must contain at least 8 characters.' },
        { status: 400 }
      );
    }

    if (!ALLOWED_ROLES.includes(cleanRole)) {
      return NextResponse.json(
        { error: 'Invalid staff role.' },
        { status: 400 }
      );
    }

    const { data: existing, error: existingError } = await supabase
      .from('users')
      .select('id')
      .eq('school_id', SCHOOL_ID)
      .ilike('email', cleanEmail)
      .maybeSingle();

    if (existingError) {
      return NextResponse.json(
        { error: 'Unable to verify email address.' },
        { status: 500 }
      );
    }

    if (existing) {
      return NextResponse.json(
        { error: 'This email address is already registered.' },
        { status: 400 }
      );
    }

    if (cleanRole === 'class_teacher' && classIds.length === 0) {
      return NextResponse.json(
        { error: 'Please assign at least one class to this class teacher.' },
        { status: 400 }
      );
    }

    const passwordHash = await bcrypt.hash(cleanPassword, 12);

    const newUser = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      school_id: SCHOOL_ID,
      full_name: cleanName,
      email: cleanEmail,
      password_hash: passwordHash,
      role: cleanRole,
      assigned_class_id: classIds[0] || null,
      phone: body.phone ? String(body.phone).trim() : null,
      status: 'active',
      created_at: new Date().toISOString(),
    };

    const { error: insertError } = await supabase
      .from('users')
      .insert([newUser]);

    if (insertError) {
      console.error('Insert user error:', insertError);
      return NextResponse.json(
        { error: 'Failed to create staff account.' },
        { status: 500 }
      );
    }

    try {
      await saveClassAssignments(newUser.id, classIds);
    } catch (assignmentError) {
      // Roll back only the newly-created account if its assignments fail.
      await supabase
        .from('users')
        .delete()
        .eq('id', newUser.id)
        .eq('school_id', SCHOOL_ID);

      throw assignmentError;
    }

    return NextResponse.json({
      success: true,
      message: 'Staff account created successfully.',
      user: {
        id: newUser.id,
        fullName: newUser.full_name,
        email: newUser.email,
        role: newUser.role,
        assignedClassId: classIds[0] || '',
        assignedClassIds: classIds,
        phone: newUser.phone,
        status: newUser.status,
      },
    });
  } catch (error) {
    console.error('Create user error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to create user account.' },
      { status: 500 }
    );
  }
}

// PUT: Update staff details, status, approval or reactivation.
export async function PUT(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester || requester.user.role !== 'school_admin') {
      return NextResponse.json(
        { error: 'Only the school administrator can update staff accounts.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const id = String(body.id || '').trim();

    if (!id) {
      return NextResponse.json(
        { error: 'A valid staff account ID is required.' },
        { status: 400 }
      );
    }

    const { data: targetUser, error: targetError } = await supabase
      .from('users')
      .select('id, full_name, email, role, status, phone, assigned_class_id')
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (targetError || !targetUser) {
      return NextResponse.json(
        { error: 'Staff account not found.' },
        { status: 404 }
      );
    }

    if (targetUser.role === 'super_admin') {
      return NextResponse.json(
        { error: 'Super administrator accounts cannot be modified here.' },
        { status: 403 }
      );
    }

    if (
      id === requester.user.id &&
      (body.role !== undefined || body.status !== undefined)
    ) {
      return NextResponse.json(
        { error: 'You cannot change your own role or account status.' },
        { status: 400 }
      );
    }

    const updates: Record<string, any> = {};

    if (body.fullName !== undefined) {
      const fullName = String(body.fullName).trim();
      if (!fullName) {
        return NextResponse.json(
          { error: 'Full name cannot be empty.' },
          { status: 400 }
        );
      }
      updates.full_name = fullName;
    }

    if (body.email !== undefined) {
      const email = String(body.email).trim().toLowerCase();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json(
          { error: 'Please enter a valid email address.' },
          { status: 400 }
        );
      }

      const { data: duplicate, error: duplicateError } = await supabase
        .from('users')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .ilike('email', email)
        .neq('id', id)
        .maybeSingle();

      if (duplicateError) {
        return NextResponse.json(
          { error: 'Unable to verify email address.' },
          { status: 500 }
        );
      }

      if (duplicate) {
        return NextResponse.json(
          { error: 'This email address is already registered.' },
          { status: 400 }
        );
      }

      updates.email = email;
    }

    if (body.role !== undefined) {
      const role = String(body.role).trim();
      if (!ALLOWED_ROLES.includes(role)) {
        return NextResponse.json(
          { error: 'Invalid staff role.' },
          { status: 400 }
        );
      }
      updates.role = role;
    }

    if (body.status !== undefined) {
      const status = String(body.status).trim();
      if (!ALLOWED_STATUSES.includes(status)) {
        return NextResponse.json(
          { error: 'Invalid staff account status.' },
          { status: 400 }
        );
      }
      updates.status = status;
    }

    const classAssignmentsProvided =
      body.assignedClassIds !== undefined ||
      body.assignedClassId !== undefined;

    const classIds = classAssignmentsProvided
      ? normalizeClassIds(body.assignedClassIds ?? body.assignedClassId)
      : [];

    const resultingRole = updates.role || targetUser.role;

    if (
      classAssignmentsProvided &&
      resultingRole === 'class_teacher' &&
      classIds.length === 0
    ) {
      return NextResponse.json(
        { error: 'A class teacher must have at least one assigned class.' },
        { status: 400 }
      );
    }

    if (classAssignmentsProvided) {
      updates.assigned_class_id = classIds[0] || null;
    }

    if (body.phone !== undefined) {
      updates.phone = body.phone ? String(body.phone).trim() : null;
    }

    if (body.password) {
      const password = String(body.password);
      if (password.length < 8) {
        return NextResponse.json(
          { error: 'Password must contain at least 8 characters.' },
          { status: 400 }
        );
      }
      updates.password_hash = await bcrypt.hash(password, 12);
    }

    if (
      Object.keys(updates).length === 0 &&
      !classAssignmentsProvided
    ) {
      return NextResponse.json(
        { error: 'No changes were provided.' },
        { status: 400 }
      );
    }

    if (Object.keys(updates).length > 0) {
      const { error: updateError } = await supabase
        .from('users')
        .update(updates)
        .eq('id', id)
        .eq('school_id', SCHOOL_ID);

      if (updateError) {
        console.error('Update staff error:', updateError);
        return NextResponse.json(
          { error: 'Failed to update staff account.' },
          { status: 500 }
        );
      }
    }

    if (classAssignmentsProvided) {
      await saveClassAssignments(id, classIds);
    } else if (targetUser.assigned_class_id) {
      // Migrate a legacy single-class assignment if needed.
      await ensureLegacyAssignment(targetUser);
    }

    if (
      targetUser.status === 'inactive' &&
      updates.status === 'active'
    ) {
      const auditSaved = await recordStaffAudit({
        requester,
        targetUser,
        action: 'STAFF_REACTIVATED',
      });

      if (!auditSaved) {
        await supabase
          .from('users')
          .update({ status: 'inactive' })
          .eq('id', id)
          .eq('school_id', SCHOOL_ID);

        return NextResponse.json(
          { error: 'Unable to save the reactivation audit record.' },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Staff account updated successfully.',
    });
  } catch (error) {
    console.error('Update staff error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update staff account.' },
      { status: 500 }
    );
  }
}

// DELETE: Deactivate a teacher without deleting historical records.
export async function DELETE(request: NextRequest) {
  try {
    const requester = await getRequester(request);

    if (!requester || requester.user.role !== 'school_admin') {
      return NextResponse.json(
        { error: 'Only the school administrator can deactivate teacher accounts.' },
        { status: 403 }
      );
    }

    const { id } = await request.json();

    if (!id || typeof id !== 'string') {
      return NextResponse.json(
        { error: 'A valid teacher account ID is required.' },
        { status: 400 }
      );
    }

    if (id === requester.user.id) {
      return NextResponse.json(
        { error: 'You cannot deactivate your own account.' },
        { status: 400 }
      );
    }

    const { data: targetUser, error: targetError } = await supabase
      .from('users')
      .select('id, role, status, full_name')
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .maybeSingle();

    if (targetError || !targetUser) {
      return NextResponse.json(
        { error: 'Teacher account not found.' },
        { status: 404 }
      );
    }

    if (!TEACHER_ROLES.includes(targetUser.role)) {
      return NextResponse.json(
        { error: 'Only teacher accounts can be deactivated here.' },
        { status: 403 }
      );
    }

    if (targetUser.status === 'inactive') {
      return NextResponse.json(
        { error: 'This teacher account is already inactive.' },
        { status: 400 }
      );
    }

    const { error: updateError } = await supabase
      .from('users')
      .update({ status: 'inactive' })
      .eq('id', id)
      .eq('school_id', SCHOOL_ID);

    if (updateError) {
      console.error('Deactivate teacher error:', updateError);
      return NextResponse.json(
        { error: 'Failed to deactivate teacher account.' },
        { status: 500 }
      );
    }

    const auditSaved = await recordStaffAudit({
      requester,
      targetUser,
      action: 'STAFF_DEACTIVATED',
    });

    if (!auditSaved) {
      const { error: rollbackError } = await supabase
        .from('users')
        .update({ status: targetUser.status })
        .eq('id', id)
        .eq('school_id', SCHOOL_ID);

      if (rollbackError) {
        console.error('Deactivation rollback error:', rollbackError);
      }

      return NextResponse.json(
        { error: 'Unable to save the audit record. Please try again.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Teacher account deactivated and audit record saved successfully.',
    });
  } catch (error) {
    console.error('Deactivate teacher error:', error);
    return NextResponse.json(
      { error: 'Failed to deactivate teacher account.' },
      { status: 500 }
    );
  }
}
