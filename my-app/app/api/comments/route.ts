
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
    ...new Set(
      (assignments || [])
        .map((item) => item.class_id)
        .filter(Boolean)
    ),
  ];

  if (assignedIds.length > 0) {
    return assignedIds;
  }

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

export async function GET(request: NextRequest) {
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
        { error: 'You are not permitted to view report comments.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);

    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const classId = searchParams.get('classId');

    if (!sessionId || !termId || !classId) {
      return NextResponse.json(
        { error: 'Missing parameters' },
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

    const [studentsRes, commentsRes] = await Promise.all([
      supabase
        .from('students')
        .select('id, admission_number, first_name, last_name, middle_name')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('status', 'active')
        .order('last_name', { ascending: true }),

      supabase
        .from('report_comments')
        .select('*')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('session_id', sessionId)
        .eq('term_id', termId)
        .order('updated_at', { ascending: false }),
    ]);

    if (studentsRes.error) throw studentsRes.error;
    if (commentsRes.error) throw commentsRes.error;

    const data = (studentsRes.data || []).map((student) => {
      const existing = (commentsRes.data || []).find(
        (comment) => comment.student_id === student.id
      );

      return {
        studentId: student.id,
        admissionNumber: student.admission_number,
        studentName: `${student.last_name} ${student.first_name} ${student.middle_name || ''}`.trim(),
        classTeacherComment: existing?.class_teacher_comment || '',
        headTeacherComment: existing?.head_teacher_comment || '',
        promotionStatus: existing?.promotion_status || 'Promoted',
        hasRecord: !!existing,
      };
    });

    return NextResponse.json({ comments: data });
  } catch (error) {
    console.error('Fetch comments error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch comments' },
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
        { error: 'You are not permitted to save report comments.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const { sessionId, termId, classId, comments } = body;

    if (
      !sessionId ||
      !termId ||
      !classId ||
      !Array.isArray(comments)
    ) {
      return NextResponse.json(
        { error: 'Missing required parameters' },
        { status: 400 }
      );
    }

    const allowed = await canAccessClass(user, classId);

    if (!allowed) {
      return NextResponse.json(
        { error: 'You do not have permission to edit comments for this class.' },
        { status: 403 }
      );
    }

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

    const studentIds: string[] = [
      ...new Set<string>(
        comments
          .map((item: { studentId?: string }) => item.studentId)
          .filter(
            (id: string | undefined): id is string =>
              typeof id === 'string' && id.length > 0
          )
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

      if (studentIds.some((id) => !validIds.has(id))) {
        return NextResponse.json(
          {
            error: 'One or more students do not belong to the selected class.',
          },
          { status: 403 }
        );
      }
    }

    const isClassTeacher = user.role === 'class_teacher';

    for (const item of comments) {
      if (!item.studentId) continue;

      // Fetch all matching records instead of using maybeSingle().
      // This safely handles students who already have duplicate records.
      const { data: existingRecords, error: findError } = await supabase
        .from('report_comments')
        .select('id')
        .eq('school_id', SCHOOL_ID)
        .eq('class_id', classId)
        .eq('student_id', item.studentId)
        .eq('session_id', sessionId)
        .eq('term_id', termId);

      if (findError) throw findError;

      const record = {
        class_teacher_comment: item.classTeacherComment || '',
        updated_at: new Date().toISOString(),
      };

      if (existingRecords && existingRecords.length > 0) {
        // Update all matching records to prevent duplicate-record errors.
        // Class teachers cannot change headmistress comments or promotion.
        const updateRecord = isClassTeacher
          ? record
          : {
              ...record,
              head_teacher_comment: item.headTeacherComment || '',
              promotion_status: item.promotionStatus || 'Promoted',
            };

        const { error: updateError } = await supabase
          .from('report_comments')
          .update(updateRecord)
          .eq('school_id', SCHOOL_ID)
          .eq('class_id', classId)
          .eq('student_id', item.studentId)
          .eq('session_id', sessionId)
          .eq('term_id', termId);

        if (updateError) throw updateError;
      } else {
        const newRecord = {
          id: `cmt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          school_id: SCHOOL_ID,
          session_id: sessionId,
          term_id: termId,
          class_id: classId,
          student_id: item.studentId,
          class_teacher_comment: item.classTeacherComment || '',
          head_teacher_comment: isClassTeacher
            ? ''
            : item.headTeacherComment || '',
          promotion_status: isClassTeacher
            ? 'Promoted'
            : item.promotionStatus || 'Promoted',
          updated_at: new Date().toISOString(),
        };

        const { error: insertError } = await supabase
          .from('report_comments')
          .insert(newRecord);

        if (insertError) throw insertError;
      }
    }

    // An audit-log failure should not make a successful comments save
    // appear to have failed.
    const { error: auditError } = await supabase
      .from('audit_logs')
      .insert({
        school_id: SCHOOL_ID,
        user_id: user.id,
        user_name: user.full_name || 'Staff',
        action: 'SAVE_COMMENTS',
        entity_type: 'report_comments',
        entity_id: classId,
        details: 'Updated report comments for class students',
      });

    if (auditError) {
      console.error('Comments audit log error:', auditError);
    }

    return NextResponse.json({
      success: true,
      message: 'Comments saved successfully',
    });
  } catch (error) {
    console.error('Save comments error:', error);

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Failed to save comments',
      },
      { status: 500 }
    );
  }
}
