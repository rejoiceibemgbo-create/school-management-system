
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

const ALL_CLASS_ROLES = [
  'super_admin',
  'school_admin',
  'head_teacher',
];

type AuthUser = {
  id: string;
  school_id: string;
  full_name: string;
  role: string;
  assigned_class_id?: string | null;
};

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) {
    return {
      user: null,
      error: NextResponse.json(
        { error: 'Authentication required. Please log in again.' },
        { status: 401 }
      ),
    };
  }

  const session = await verifySessionToken(token);

  if (!session?.userId || !session?.schoolId) {
    return {
      user: null,
      error: NextResponse.json(
        { error: 'Invalid session. Please log in again.' },
        { status: 401 }
      ),
    };
  }

  const { data: user, error } = await supabase
    .from('users')
    .select('id, school_id, full_name, role, status, assigned_class_id')
    .eq('id', session.userId)
    .eq('school_id', session.schoolId)
    .maybeSingle();

  if (error) throw error;

  if (!user || user.status !== 'active') {
    return {
      user: null,
      error: NextResponse.json(
        { error: 'Your account is inactive or unavailable.' },
        { status: 401 }
      ),
    };
  }

  if (user.school_id !== SCHOOL_ID) {
    return {
      user: null,
      error: NextResponse.json(
        { error: 'You do not have access to this school.' },
        { status: 403 }
      ),
    };
  }

  return {
    user: user as AuthUser,
    error: null,
  };
}

async function getTeacherClassIds(user: AuthUser): Promise<string[]> {
  const { data: assignments, error } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', user.id);

  if (error) throw error;

  const assignedIds = [
    ...new Set((assignments || []).map((item) => item.class_id).filter(Boolean)),
  ];

  if (assignedIds.length > 0) {
    return assignedIds;
  }

  // Migrate an existing single-class assignment when no new assignments exist.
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
  user: AuthUser,
  classId: string
): Promise<boolean> {
  if (ALL_CLASS_ROLES.includes(user.role)) {
    return true;
  }

  if (user.role !== 'class_teacher') {
    return false;
  }

  const assignedClassIds = await getTeacherClassIds(user);

  return assignedClassIds.includes(classId);
}

function clampRating(value: unknown): number {
  const number = Number(value);

  if (!Number.isFinite(number)) return 4;

  return Math.min(5, Math.max(1, number));
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (auth.error || !auth.user) {
      return auth.error!;
    }

    const user = auth.user;
    const { searchParams } = new URL(request.url);

    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const classId = searchParams.get('classId');
    const studentId = searchParams.get('studentId');

    if (!sessionId || !termId) {
      return NextResponse.json(
        { error: 'Missing parameters' },
        { status: 400 }
      );
    }

    // Fetch one student's conduct assessment.
    if (studentId) {
      const { data: student, error: studentError } = await supabase
        .from('students')
        .select('id, class_id')
        .eq('school_id', SCHOOL_ID)
        .eq('id', studentId)
        .maybeSingle();

      if (studentError) throw studentError;

      if (!student) {
        return NextResponse.json(
          { error: 'Student not found.' },
          { status: 404 }
        );
      }

      const allowed = await canAccessClass(user, student.class_id);

      if (!allowed) {
        return NextResponse.json(
          { error: 'You do not have access to this student.' },
          { status: 403 }
        );
      }

      const { data: conduct, error } = await supabase
        .from('conduct_assessments')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('student_id', studentId)
        .eq('session_id', sessionId)
        .eq('term_id', termId)
        .maybeSingle();

      if (error) throw error;

      return NextResponse.json({ conduct: conduct || null });
    }

    if (!classId) {
      return NextResponse.json(
        { error: 'Class ID is required.' },
        { status: 400 }
      );
    }

    const allowed = await canAccessClass(user, classId);

    if (!allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this class.' },
        { status: 403 }
      );
    }

    const [studentsRes, assessmentsRes] = await Promise.all([
      supabase
        .from('students')
        .select('id, admission_number, first_name, last_name, middle_name')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('status', 'active')
        .order('last_name', { ascending: true }),

      supabase
        .from('conduct_assessments')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('session_id', sessionId)
        .eq('term_id', termId),
    ]);

    if (studentsRes.error) throw studentsRes.error;
    if (assessmentsRes.error) throw assessmentsRes.error;

    const result = (studentsRes.data || []).map((student) => {
      const existing = (assessmentsRes.data || []).find(
        (assessment) => assessment.student_id === student.id
      );

      return {
        studentId: student.id,
        admissionNumber: student.admission_number,
        studentName: `${student.last_name} ${student.first_name} ${student.middle_name || ''}`.trim(),
        punctuality: existing?.punctuality ?? 4,
        regularity: existing?.regularity ?? 4,
        neatness: existing?.neatness ?? 4,
        honesty: existing?.honesty ?? 4,
        obedience: existing?.obedience ?? 4,
        respect: existing?.respect ?? 4,
        participation: existing?.participation ?? 4,
        cooperation: existing?.cooperation ?? 4,
        leadership: existing?.leadership ?? 4,
        responsibility: existing?.responsibility ?? 4,
        hasRecord: !!existing,
      };
    });

    return NextResponse.json({ students: result });
  } catch (error) {
    console.error('Fetch conduct assessments error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch conduct assessments' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (auth.error || !auth.user) {
      return auth.error!;
    }

    const user = auth.user;

    if (
      !ALL_CLASS_ROLES.includes(user.role) &&
      user.role !== 'class_teacher'
    ) {
      return NextResponse.json(
        { error: 'You are not permitted to save conduct assessments.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const { sessionId, termId, classId, assessments } = body;

    if (
      !sessionId ||
      !termId ||
      !classId ||
      !Array.isArray(assessments)
    ) {
      return NextResponse.json(
        { error: 'Missing required assessment parameters' },
        { status: 400 }
      );
    }

    const allowed = await canAccessClass(user, classId);

    if (!allowed) {
      return NextResponse.json(
        { error: 'You do not have permission to assess this class.' },
        { status: 403 }
      );
    }

    // Confirm that the selected class belongs to this school.
    const { data: schoolClass, error: classError } = await supabase
      .from('classes')
      .select('id')
      .eq('school_id', SCHOOL_ID)
      .eq('id', classId)
      .maybeSingle();

    if (classError) throw classError;

    if (!schoolClass) {
      return NextResponse.json(
        { error: 'Class not found.' },
        { status: 404 }
      );
    }

    // Confirm that every submitted student belongs to the selected class.
   const studentIds = [
  ...new Set(
    assessments
      .map((item: { studentId?: string }) => item.studentId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  ),
];
    if (studentIds.length > 0) {
      const { data: validStudents, error: studentsError } = await supabase
        .from('students')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .in('id', studentIds);

      if (studentsError) throw studentsError;

      const validIds = new Set(
        (validStudents || []).map((student) => student.id)
      );

      if (studentIds.some((id: string) => !validIds.has(id))) {
        return NextResponse.json(
          {
            error: 'One or more students do not belong to the selected class.',
          },
          { status: 403 }
        );
      }
    }

    const { data: term, error: termError } = await supabase
      .from('academic_terms')
      .select('is_locked')
      .eq('id', termId)
      .maybeSingle();

    if (termError) throw termError;

    if (term?.is_locked) {
      return NextResponse.json(
        { error: 'This term is locked. Conduct assessments cannot be modified.' },
        { status: 403 }
      );
    }

    const conductRows = [];

    for (const item of assessments) {
      if (!item.studentId) continue;

      const { data: existing, error: existingError } = await supabase
        .from('conduct_assessments')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('student_id', item.studentId)
        .eq('session_id', sessionId)
        .eq('term_id', termId)
        .maybeSingle();

      if (existingError) throw existingError;

      conductRows.push({
        id:
          existing?.id ||
          `cnd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        school_id: SCHOOL_ID,
        session_id: sessionId,
        term_id: termId,
        class_id: classId,
        student_id: item.studentId,
        punctuality: clampRating(item.punctuality),
        regularity: clampRating(item.regularity),
        neatness: clampRating(item.neatness),
        honesty: clampRating(item.honesty),
        obedience: clampRating(item.obedience),
        respect: clampRating(item.respect),
        participation: clampRating(item.participation),
        cooperation: clampRating(item.cooperation),
        leadership: clampRating(item.leadership),
        responsibility: clampRating(item.responsibility),
        updated_at: new Date().toISOString(),
      });
    }

    if (conductRows.length > 0) {
      const { error: saveError } = await supabase
        .from('conduct_assessments')
        .upsert(conductRows, { onConflict: 'id' });

      if (saveError) throw saveError;
    }

    const { error: auditError } = await supabase
      .from('audit_logs')
      .insert({
        school_id: SCHOOL_ID,
        user_id: user.id,
        user_name: user.full_name || 'Staff',
        action: 'SAVE_CONDUCT',
        entity_type: 'conduct',
        entity_id: classId,
        details: 'Updated conduct assessments for class students',
      });

    if (auditError) throw auditError;

    return NextResponse.json({
      success: true,
      message: 'Conduct assessments saved successfully',
    });
  } catch (error) {
    console.error('Save conduct assessments error:', error);

    return NextResponse.json(
      { error: 'Failed to save conduct assessments' },
      { status: 500 }
    );
  }
}
