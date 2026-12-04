
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const VIEW_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
  'class_teacher',
];

const MANAGE_ROLES = [
  'super_admin',
  'school_admin',
];

function mapClass(
  cls: any,
  studentCount = 0,
  teacherName = 'Unassigned'
) {
  return {
    id: cls.id,
    schoolId: cls.school_id,
    name: cls.name,
    arm: cls.arm || '',
    category: cls.category,
    order: cls.class_order,
    classTeacherId: cls.class_teacher_id || undefined,
    capacity: cls.capacity,
    createdAt: cls.created_at,
    studentCount,
    teacherName,
  };
}

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) return null;

  const session = await verifySessionToken(token);

  if (!session?.userId || session.schoolId !== SCHOOL_ID) {
    return null;
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, full_name, role, status, school_id, assigned_class_id')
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

  // Support older single-class assignments.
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

  // Final compatibility fallback for older class records.
  const { data: legacyClasses, error: legacyError } = await supabase
    .from('classes')
    .select('id')
    .eq('school_id', SCHOOL_ID)
    .eq('class_teacher_id', user.id);

  if (legacyError) throw legacyError;

  const legacyIds = (legacyClasses || []).map((item) => item.id);

  if (legacyIds.length > 0) {
    const legacyAssignments = legacyIds.map((classId) => ({
      school_id: SCHOOL_ID,
      teacher_id: user.id,
      class_id: classId,
    }));

    const { error: insertError } = await supabase
      .from('teacher_class_assignments')
      .upsert(legacyAssignments, {
        onConflict: 'school_id,teacher_id,class_id',
      });

    if (insertError) throw insertError;
  }

  return legacyIds;
}

async function logAudit(
  user: { id: string; full_name?: string | null },
  action: string,
  id: string,
  details: string
) {
  const { error } = await supabase.from('audit_logs').insert({
    id: `audit_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 8)}`,
    school_id: SCHOOL_ID,
    user_id: user.id,
    user_name: user.full_name || 'Administrator',
    action,
    entity_type: 'class',
    entity_id: id,
    details,
  });

  if (error) {
    console.error('Class audit log error:', error);
  }
}

async function validateClassTeacher(classTeacherId: string | null) {
  if (!classTeacherId) return true;

  const { data, error } = await supabase
    .from('users')
    .select('id')
    .eq('id', classTeacherId)
    .eq('school_id', SCHOOL_ID)
    .eq('role', 'class_teacher')
    .eq('status', 'active')
    .maybeSingle();

  if (error) throw error;

  return Boolean(data);
}

// GET: Fetch classes available to the logged-in user.
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!VIEW_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'You do not have permission to view classes.' },
        { status: 403 }
      );
    }

    const [
      classesRes,
      studentsRes,
      usersRes,
    ] = await Promise.all([
      supabase
        .from('classes')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .order('class_order', { ascending: true }),

      supabase
        .from('students')
        .select('id, class_id')
        .eq('school_id', SCHOOL_ID)
        .eq('status', 'active'),

      supabase
        .from('users')
        .select('id, full_name')
        .eq('school_id', SCHOOL_ID),
    ]);

    if (classesRes.error) throw classesRes.error;
    if (studentsRes.error) throw studentsRes.error;
    if (usersRes.error) throw usersRes.error;

    let availableClasses = classesRes.data || [];

    if (user.role === 'class_teacher') {
      const assignedClassIds = await getTeacherClassIds(user);

      availableClasses = availableClasses.filter((cls) =>
        assignedClassIds.includes(cls.id)
      );
    }

    const classes = availableClasses.map((cls) => {
      const studentCount = (studentsRes.data || []).filter(
        (student) => student.class_id === cls.id
      ).length;

      const teacher = (usersRes.data || []).find(
        (item) => item.id === cls.class_teacher_id
      );

      return mapClass(
        cls,
        studentCount,
        teacher?.full_name || 'Unassigned'
      );
    });

    return NextResponse.json({ classes });
  } catch (error) {
    console.error('Fetch classes error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch classes' },
      { status: 500 }
    );
  }
}

// POST: Only School Admin and Super Admin can create classes.
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!MANAGE_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Only administrators can create classes.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    if (typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json(
        { error: 'Class name is required.' },
        { status: 400 }
      );
    }

    const classTeacherId = body.classTeacherId || null;

    if (!(await validateClassTeacher(classTeacherId))) {
      return NextResponse.json(
        { error: 'The selected class teacher is invalid or inactive.' },
        { status: 400 }
      );
    }

    const { data: existingClasses, error: fetchError } = await supabase
      .from('classes')
      .select('class_order')
      .eq('school_id', SCHOOL_ID);

    if (fetchError) throw fetchError;

    const nextOrder = existingClasses?.length
      ? Math.max(
          ...existingClasses.map((cls) => Number(cls.class_order))
        ) + 1
      : 1;

    const newClass = {
      id: `cls_${Date.now()}_${Math.random()
        .toString(36)
        .substring(2, 6)}`,
      school_id: SCHOOL_ID,
      name: body.name.trim(),
      arm: typeof body.arm === 'string' ? body.arm.trim() : '',
      category: body.category || 'primary',
      class_order: body.order ? Number(body.order) : nextOrder,
      class_teacher_id: classTeacherId,
      capacity: body.capacity ? Number(body.capacity) : 35,
    };

    const { data, error } = await supabase
      .from('classes')
      .insert(newClass)
      .select()
      .single();

    if (error) throw error;

    await logAudit(
      user,
      'CREATE_CLASS',
      data.id,
      `Created class: ${data.name}`
    );

    return NextResponse.json({
      success: true,
      class: mapClass(data),
    });
  } catch (error) {
    console.error('Create class error:', error);

    return NextResponse.json(
      { error: 'Failed to create class' },
      { status: 500 }
    );
  }
}

// PUT: Only School Admin and Super Admin can edit classes.
export async function PUT(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!MANAGE_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Only administrators can update classes.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    if (!body.id) {
      return NextResponse.json(
        { error: 'Class ID is required.' },
        { status: 400 }
      );
    }

    const updates: Record<string, any> = {};

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return NextResponse.json(
          { error: 'Class name cannot be empty.' },
          { status: 400 }
        );
      }

      updates.name = body.name.trim();
    }

    if (body.arm !== undefined) {
      updates.arm = typeof body.arm === 'string' ? body.arm.trim() : '';
    }

    if (body.category !== undefined) {
      updates.category = body.category;
    }

    if (body.order !== undefined) {
      updates.class_order = Number(body.order);
    }

    if (body.classTeacherId !== undefined) {
      const classTeacherId = body.classTeacherId || null;

      if (!(await validateClassTeacher(classTeacherId))) {
        return NextResponse.json(
          { error: 'The selected class teacher is invalid or inactive.' },
          { status: 400 }
        );
      }

      updates.class_teacher_id = classTeacherId;
    }

    if (body.capacity !== undefined) {
      updates.capacity = Number(body.capacity);
    }

    const { data, error } = await supabase
      .from('classes')
      .update(updates)
      .eq('id', body.id)
      .eq('school_id', SCHOOL_ID)
      .select()
      .maybeSingle();

    if (error) throw error;

    if (!data) {
      return NextResponse.json(
        { error: 'Class not found.' },
        { status: 404 }
      );
    }

    await logAudit(
      user,
      'UPDATE_CLASS',
      body.id,
      `Updated class: ${data.name}`
    );

    return NextResponse.json({
      success: true,
      class: mapClass(data),
    });
  } catch (error) {
    console.error('Update class error:', error);

    return NextResponse.json(
      { error: 'Failed to update class' },
      { status: 500 }
    );
  }
}

// DELETE: Only School Admin and Super Admin can delete empty classes.
export async function DELETE(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in again.' },
        { status: 401 }
      );
    }

    if (!MANAGE_ROLES.includes(user.role)) {
      return NextResponse.json(
        { error: 'Only administrators can delete classes.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Class ID is required.' },
        { status: 400 }
      );
    }

    const { count, error: countError } = await supabase
      .from('students')
      .select('id', { count: 'exact', head: true })
      .eq('school_id', SCHOOL_ID)
      .eq('class_id', id);

    if (countError) throw countError;

    if ((count || 0) > 0) {
      return NextResponse.json(
        {
          error: `Cannot delete class. It contains ${count} registered student(s). Reassign them first.`,
        },
        { status: 400 }
      );
    }

    const { data: deleted, error } = await supabase
      .from('classes')
      .delete()
      .eq('id', id)
      .eq('school_id', SCHOOL_ID)
      .select()
      .maybeSingle();

    if (error) throw error;

    if (!deleted) {
      return NextResponse.json(
        { error: 'Class not found.' },
        { status: 404 }
      );
    }

    await logAudit(
      user,
      'DELETE_CLASS',
      id,
      `Deleted class: ${deleted.name}`
    );

    return NextResponse.json({
      success: true,
      message: 'Class deleted successfully',
    });
  } catch (error) {
    console.error('Delete class error:', error);

    return NextResponse.json(
      { error: 'Failed to delete class' },
      { status: 500 }
    );
  }
}
